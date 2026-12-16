import { lt } from 'drizzle-orm';
import { appLog, type Db, type NewAppLogRow } from '@frontrangesystems/business-os-db';

/**
 * App log: failures an admin needs to see on the Logs page.
 *
 * Two writers feed the `app_log` table: the server (one row per response with
 * status >= 500, see app.ts) and the browser (POST /api/client-log, see
 * routes/logs.ts). Agent failures are not copied in; GET /api/logs reads them
 * from agent_runs and merges them with `mergeLogEntries`.
 *
 * Nothing here may store a secret: no request bodies, no query strings, no
 * authorization or cookie headers. URLs are reduced to their path.
 */

export const MESSAGE_MAX = 1000;
export const STACK_MAX = 8000;
export const APP_LOG_RETENTION_DAYS = 30;

/** Path only: drops the query string and fragment so tokens never get stored or logged. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/** Truncates to `max` chars, marking the cut so a reader knows text is missing. */
export function capText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Token bucket keyed by a string (an IP, or one fixed key for a global cap).
 * Each key holds up to `capacity` tokens and refills at `capacity` per
 * `windowMs`. In memory, per process. The key map is bounded: when it grows
 * past `maxKeys` the full (idle) buckets are dropped first, then the rest.
 */
export class TokenBucket {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly capacity: number,
    private readonly windowMs = 60_000,
    private readonly maxKeys = 10_000,
  ) {}

  take(key = '', now = Date.now()): boolean {
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) this.evict(now);
      b = { tokens: this.capacity, at: now };
      this.buckets.set(key, b);
    } else {
      const refill = ((now - b.at) / this.windowMs) * this.capacity;
      b.tokens = Math.min(this.capacity, b.tokens + refill);
      b.at = now;
    }
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  private evict(now: number): void {
    for (const [k, b] of this.buckets) {
      if (b.tokens + ((now - b.at) / this.windowMs) * this.capacity >= this.capacity) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= this.maxKeys) this.buckets.clear();
  }
}

interface WarnLogger {
  warn(obj: object, msg: string): void;
}

/**
 * Inserts one app_log row. Never throws: an insert error is logged at warn and
 * swallowed, so a broken log write can never break the request that caused it.
 * Message and url are capped, and the url is reduced to its path.
 */
export async function insertAppLog(db: Db, row: NewAppLogRow, log?: WarnLogger): Promise<void> {
  try {
    await db.insert(appLog).values({
      ...row,
      message: capText(row.message || 'Unknown error', MESSAGE_MAX),
      url: row.url == null ? row.url : capText(stripQuery(row.url), 2000),
    });
  } catch (err) {
    log?.warn({ err }, 'app_log insert failed');
  }
}

/** Fire and forget insertAppLog: the caller never waits on, or sees, the write. */
export function writeAppLog(db: Db, row: NewAppLogRow, log?: WarnLogger): void {
  void insertAppLog(db, row, log);
}

/** Deletes app_log rows older than the retention window. Returns the count removed. */
export async function pruneAppLog(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - APP_LOG_RETENTION_DAYS * 24 * 3600_000);
  const removed = await db
    .delete(appLog)
    .where(lt(appLog.at, cutoff))
    .returning({ id: appLog.id });
  return removed.length;
}

/**
 * Runs pruneAppLog once now and then hourly. The interval is unref'd so it
 * never keeps the process alive. Returns a stop function for shutdown.
 */
export function startAppLogPruner(db: Db, log?: WarnLogger): () => void {
  const run = (): void => {
    pruneAppLog(db).catch((err: unknown) => log?.warn({ err }, 'app_log prune failed'));
  };
  run();
  const timer = setInterval(run, 3600_000);
  timer.unref();
  return () => clearInterval(timer);
}

// -----------------------------------------------------------------------------
// Read side: one list from app_log rows and failed agent runs
// -----------------------------------------------------------------------------

export type LogSource = 'browser' | 'server' | 'agent';

/** One row on the Logs page, whatever it came from. */
export interface LogEntry {
  /** Unique across sources: `app:<id>` or `run:<uuid>`. */
  id: string;
  at: Date;
  source: LogSource;
  level: 'error' | 'warn';
  userId: string | null;
  userEmail: string | null;
  requestId: string | null;
  method: string | null;
  /** Server: request path. Browser: the failing call's path, or the page. Agent: the run's page. */
  url: string | null;
  status: number | null;
  message: string;
  detail: Record<string, unknown> | null;
}

export interface AppLogReadRow {
  id: number;
  at: Date;
  source: 'browser' | 'server';
  level: 'error' | 'warn';
  userId: string | null;
  userEmail: string | null;
  requestId: string | null;
  method: string | null;
  url: string | null;
  status: number | null;
  message: string;
  detail: unknown;
}

export interface AgentRunReadRow {
  id: string;
  agentSlug: string;
  startedAt: Date;
  endedAt: Date | null;
  ok: boolean | null;
  summary: string | null;
  details: unknown;
  trigger: string;
  triggeredBy: string | null;
  userEmail: string | null;
}

/**
 * Merges app_log rows and failed or stuck agent runs into one newest-first
 * list, capped at `limit`. Pure: the route does the reads, this does the shape.
 */
export function mergeLogEntries(
  appRows: AppLogReadRow[],
  runs: AgentRunReadRow[],
  limit: number,
): LogEntry[] {
  const fromApp: LogEntry[] = appRows.map((r) => ({
    id: `app:${r.id}`,
    at: r.at,
    source: r.source,
    level: r.level,
    userId: r.userId,
    userEmail: r.userEmail,
    requestId: r.requestId,
    method: r.method,
    url: r.url,
    status: r.status,
    message: r.message,
    detail: isRecord(r.detail) ? r.detail : null,
  }));
  const fromRuns: LogEntry[] = runs.map((r) => {
    const stuck = r.endedAt === null;
    const err = isRecord(r.details) && typeof r.details.error === 'string' ? r.details.error : null;
    return {
      id: `run:${r.id}`,
      at: r.startedAt,
      source: 'agent' as const,
      level: 'error' as const,
      userId: r.triggeredBy,
      userEmail: r.userEmail,
      requestId: r.id,
      method: null,
      url: `/runs/${r.id}`,
      status: null,
      message: stuck
        ? `${r.agentSlug} run started over an hour ago and never finished`
        : `${r.agentSlug}: ${r.summary ?? 'run failed'}`,
      detail: {
        agentSlug: r.agentSlug,
        runId: r.id,
        trigger: r.trigger,
        stuck,
        ...(err ? { error: err } : {}),
      },
    };
  });
  return [...fromApp, ...fromRuns]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, limit);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
