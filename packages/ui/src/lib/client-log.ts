/**
 * Browser error reporting to the admin Logs page (POST /api/client-log).
 *
 * Failures that happen only in the browser (a module's own error, an uncaught
 * exception, a request that never reached the server) used to leave no trace.
 * `reportClientError` queues a report in localStorage and sends it; anything
 * that can't be sent yet (offline, network down) waits in the queue and goes
 * out on the next page load or when the browser comes back online.
 *
 * Rules:
 *  - Sends with raw fetch + keepalive, never the api() helper, so a failed
 *    report can't report itself.
 *  - Never throws, and never touches storage outside try/catch (private
 *    windows and full quotas fall back to an in-memory queue).
 *  - Sends no secrets: the page is a path (no query string), and callers
 *    should put only plain, non-sensitive values in `detail`.
 */

export interface ClientErrorReport {
  /** What went wrong, in a line. Capped at 1000 chars. */
  message: string;
  /**
   * Extra context. `stack`, `method`, `url` (a path) and `status` are shown
   * as their own fields on the Logs page; other plain values (strings,
   * numbers, booleans) are kept as-is. Nested objects are dropped.
   */
  detail?: Record<string, unknown>;
  /** The page the user was on. Defaults to the current path. */
  page?: string;
  /** Defaults to 'error'. */
  level?: 'error' | 'warn';
}

interface QueuedReport {
  id: string;
  message: string;
  level: 'error' | 'warn';
  page: string;
  detail?: Record<string, unknown>;
}

export const CLIENT_LOG_PATH = '/api/client-log';
const STORAGE_KEY = 'bos:client-log-queue';
const QUEUE_MAX = 20;
const MESSAGE_MAX = 1000;
const STACK_MAX = 8000;
const VALUE_MAX = 500;

// Used when localStorage is unavailable or throws.
let memoryQueue: QueuedReport[] = [];

function readQueue(): QueuedReport[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return memoryQueue;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedReport[]) : [];
  } catch {
    return memoryQueue;
  }
}

function writeQueue(q: QueuedReport[]): void {
  const trimmed = q.slice(-QUEUE_MAX);
  memoryQueue = trimmed;
  try {
    if (trimmed.length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Storage blocked or full: the in-memory copy still holds it for this page.
  }
}

function pathOnly(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/** Plain values only, strings capped, so a report stays well under the server's 16 KB limit. */
function cleanDetail(detail: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!detail) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail).slice(0, 24)) {
    if (typeof v === 'string') {
      const s = k === 'url' ? pathOnly(v) : v;
      out[k] = s.slice(0, k === 'stack' ? STACK_MAX : VALUE_MAX);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    }
  }
  return out;
}

function currentPath(): string {
  try {
    return window.location.pathname;
  } catch {
    return '';
  }
}

/**
 * Report a browser-side failure to the admin Logs page. Safe to call anywhere,
 * any number of times: it never throws, keeps at most 20 unsent reports, and
 * the server rate limits.
 */
export function reportClientError(report: ClientErrorReport): void {
  try {
    const item: QueuedReport = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      message: String(report.message || 'Unknown error').slice(0, MESSAGE_MAX),
      level: report.level ?? 'error',
      page: pathOnly(report.page ?? currentPath()).slice(0, VALUE_MAX),
      detail: cleanDetail(report.detail),
    };
    writeQueue([...readQueue(), item]);
    void flushClientErrors();
  } catch {
    // Reporting must never become the error.
  }
}

let flushing = false;

/**
 * Sends queued reports, oldest first. Stops at the first network failure and
 * leaves the rest queued for later. A report the server answered (any status,
 * including 429 or 400) is dropped: retrying would not change the answer.
 */
export async function flushClientErrors(): Promise<void> {
  if (flushing) return;
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  } catch {
    // ignore
  }
  flushing = true;
  try {
    for (;;) {
      const next = readQueue()[0];
      if (!next) break;
      const { id, ...body } = next;
      try {
        await fetch(CLIENT_LOG_PATH, {
          method: 'POST',
          credentials: 'include',
          keepalive: true,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      } catch {
        break; // Network down: keep it for the next flush.
      }
      writeQueue(readQueue().filter((q) => q.id !== id));
    }
  } catch {
    // ignore
  } finally {
    flushing = false;
  }
}

// Errors already reported (by the api() helper) so the unhandled-rejection
// listener doesn't send the same failure twice.
const alreadyReported = new WeakSet<object>();

/** Marks an error as reported so the global listeners skip it. */
export function markReported(err: unknown): void {
  if (typeof err === 'object' && err !== null) alreadyReported.add(err);
}

let installed = false;
let leaving = false;

/**
 * True while the page is hidden or unloading. Requests the browser drops on
 * navigation fail with "Failed to fetch"; those are noise, not failures.
 */
export function pageIsLeaving(): boolean {
  try {
    return leaving || document.visibilityState === 'hidden';
  } catch {
    return leaving;
  }
}

/**
 * Wires the global listeners once: uncaught errors and unhandled promise
 * rejections are reported, and the queue is flushed now and whenever the
 * browser comes back online. Called by the operator app at mount.
 */
export function installClientErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  try {
    window.addEventListener('error', (event: ErrorEvent) => {
      const message = event.message || (event.error instanceof Error ? event.error.message : '');
      // Benign browser noise, not a failure.
      if (!message || /ResizeObserver loop/.test(message)) return;
      if (alreadyReported.has(event.error as object)) return;
      reportClientError({
        message,
        detail: {
          kind: 'uncaught',
          stack: event.error instanceof Error ? event.error.stack : undefined,
          file: event.filename ? pathOnly(event.filename) : undefined,
          line: event.lineno,
          column: event.colno,
        },
      });
    });
    window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
      const reason: unknown = event.reason;
      if (typeof reason === 'object' && reason !== null && alreadyReported.has(reason)) return;
      if (reason instanceof Error && reason.name === 'AbortError') return;
      reportClientError({
        message: reason instanceof Error ? reason.message : String(reason),
        detail: { kind: 'unhandledrejection', stack: reason instanceof Error ? reason.stack : undefined },
      });
    });
    window.addEventListener('pagehide', () => {
      leaving = true;
    });
    window.addEventListener('beforeunload', () => {
      leaving = true;
      // If the unload is cancelled (an "unsaved changes" prompt), the page lives on.
      window.setTimeout(() => {
        leaving = false;
      }, 3000);
    });
    // Back from the bfcache, or a cancelled unload: the page is live again.
    window.addEventListener('pageshow', () => {
      leaving = false;
    });
    window.addEventListener('online', () => void flushClientErrors());
    if (document.readyState === 'complete') void flushClientErrors();
    else window.addEventListener('load', () => void flushClientErrors(), { once: true });
  } catch {
    // ignore
  }
}
