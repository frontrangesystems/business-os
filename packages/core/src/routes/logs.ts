import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, gte, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { agentRuns, appLog, users } from '@frontrangesystems/business-os-db';
import { requireUser, requireRole, readSessionCookie } from './_require-user.js';
import { lookupSession } from '../auth/sessions.js';
import {
  TokenBucket,
  capText,
  insertAppLog,
  mergeLogEntries,
  stripQuery,
  STACK_MAX,
} from '../app-log.js';

/**
 * Logs API.
 *
 *   POST /api/client-log — the browser reports an error it hit (a failed API
 *     call, an uncaught exception, a module's own failure). Anonymous allowed,
 *     so a failure on the login page still lands. Rate limited per client IP
 *     and per process, 16 KB body cap, JSON only. The user comes from the
 *     session cookie, never the body. Always 204 on success; nothing echoed.
 *
 *   GET /api/logs — admin view: app_log rows plus failed and stuck agent runs
 *     (read from agent_runs, not copied), newest first, max 500.
 */

const CLIENT_LOG_BODY_LIMIT = 16 * 1024;
const LOGS_MAX = 500;
const DETAIL_KEYS_MAX = 20;
const DETAIL_STRING_MAX = 500;
// Keys a careless caller might put a secret under. Dropped, never stored.
const SECRET_KEY_RE = /pass|secret|token|cookie|auth|key|session|credential|code|otp|jwt|bearer/i;

const ClientLogBody = z.object({
  message: z.string().trim().min(1).max(4000),
  level: z.enum(['error', 'warn']).default('error'),
  page: z.string().max(2000).optional(),
  detail: z.record(z.unknown()).optional(),
});

const LogsQuery = z.object({
  since: z.enum(['24h', '7d', '30d']).default('24h'),
  source: z.enum(['browser', 'server', 'agent', 'all']).default('all'),
  level: z.enum(['error', 'warn']).optional(),
  userId: z.string().uuid().optional(),
});

const SINCE_MS: Record<'24h' | '7d' | '30d', number> = {
  '24h': 24 * 3600_000,
  '7d': 7 * 24 * 3600_000,
  '30d': 30 * 24 * 3600_000,
};

/**
 * The client's IP for rate limiting. Fly sets `fly-client-ip` at its edge and
 * a client can't override it there; X-Forwarded-For (what req.ip reads under
 * trustProxy) is client-controlled, so it is deliberately not used.
 *
 * `fly-client-ip` is only trustworthy behind Fly's proxy. Anywhere else (local
 * dev, another host) a caller can set it and pick a fresh bucket per request;
 * the process-wide cap below is the backstop that still bounds the writes.
 */
function clientIp(req: FastifyRequest): string {
  const fly = req.headers['fly-client-ip'];
  if (typeof fly === 'string' && fly) return fly;
  return req.socket.remoteAddress ?? 'unknown';
}

interface CleanDetail {
  method: string | null;
  url: string | null;
  status: number | null;
  detail: Record<string, unknown>;
}

/**
 * Keeps only what is safe and useful from a browser-sent detail object: a
 * capped stack, the failing call's method/path/status (lifted into columns),
 * and up to 20 other primitive values with strings capped. Nested objects and
 * secret-looking keys are dropped; any `url` loses its query string.
 */
function cleanDetail(raw: Record<string, unknown> | undefined): CleanDetail {
  const out: CleanDetail = { method: null, url: null, status: null, detail: {} };
  if (!raw) return out;
  let kept = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'stack') {
      if (typeof v === 'string') out.detail.stack = capText(v, STACK_MAX);
      continue;
    }
    if (k === 'method') {
      if (typeof v === 'string') out.method = v.slice(0, 10).toUpperCase();
      continue;
    }
    if (k === 'url') {
      if (typeof v === 'string') out.url = capText(stripQuery(v), 2000);
      continue;
    }
    if (k === 'status') {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1000) out.status = v;
      continue;
    }
    if (SECRET_KEY_RE.test(k) || kept >= DETAIL_KEYS_MAX) continue;
    if (typeof v === 'string') out.detail[k.slice(0, 64)] = capText(v, DETAIL_STRING_MAX);
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out.detail[k.slice(0, 64)] = v;
    else continue;
    kept += 1;
  }
  return out;
}

export function registerLogRoutes(app: FastifyInstance): void {
  // Per-instance (so per-process) limits: ~20/min per client IP and 60/min overall.
  const perIp = new TokenBucket(20);
  const global = new TokenBucket(60);

  // ---------- POST /api/client-log ----------
  app.post(
    '/api/client-log',
    {
      bodyLimit: CLIENT_LOG_BODY_LIMIT,
      // Parse failures (malformed JSON, oversized or unsupported bodies) get a
      // fixed reply. Fastify's default message can quote the body back.
      errorHandler: (error, _req, reply) => {
        const status = error.statusCode ?? 500;
        if (status === 413) return reply.code(413).send({ error: 'payload_too_large' });
        if (status === 415) return reply.code(415).send({ error: 'unsupported_media_type' });
        if (status >= 400 && status < 500) return reply.code(400).send({ error: 'invalid_input' });
        return reply.code(500).send({ error: 'internal' });
      },
    },
    async (req, reply) => {
      const type = req.headers['content-type'] ?? '';
      if (!type.toLowerCase().startsWith('application/json')) {
        reply.code(415).send({ error: 'unsupported_media_type' });
        return;
      }
      if (!perIp.take(clientIp(req)) || !global.take()) {
        reply.code(429).send({ error: 'rate_limited' });
        return;
      }
      const body = ClientLogBody.safeParse(req.body);
      if (!body.success) {
        reply.code(400).send({ error: 'invalid_input' });
        return;
      }

      // Optional identity: a valid session attributes the row; no session is fine.
      let userId: string | null = null;
      const token = readSessionCookie(req);
      if (token) {
        const session = await lookupSession(req.deps.db, token).catch(() => null);
        userId = session?.user.id ?? null;
      }

      const { method, url, status, detail } = cleanDetail(body.data.detail);
      const page = body.data.page ? capText(stripQuery(body.data.page), 500) : null;
      const ua = req.headers['user-agent'];
      if (page) detail.page = page;
      if (typeof ua === 'string') detail.userAgent = capText(ua, DETAIL_STRING_MAX);

      await insertAppLog(
        req.deps.db,
        {
          source: 'browser',
          level: body.data.level,
          userId,
          requestId: req.requestId,
          method,
          url: url ?? page,
          status,
          message: body.data.message,
          detail,
        },
        req.log,
      );
      reply.code(204).send();
    },
  );

  // ---------- GET /api/logs ----------
  app.get('/api/logs', { preHandler: [requireUser, requireRole('admin')] }, async (req, reply) => {
    const q = LogsQuery.safeParse(req.query);
    if (!q.success) {
      reply.code(400).send({ error: 'invalid_input' });
      return;
    }
    const { since, source, level, userId } = q.data;
    const from = new Date(Date.now() - SINCE_MS[since]);
    const db = req.deps.db;

    let appRows: Parameters<typeof mergeLogEntries>[0] = [];
    if (source !== 'agent') {
      const filters: SQL[] = [gte(appLog.at, from)];
      if (source !== 'all') filters.push(eq(appLog.source, source));
      if (level) filters.push(eq(appLog.level, level));
      if (userId) filters.push(eq(appLog.userId, userId));
      appRows = await db
        .select({
          id: appLog.id,
          at: appLog.at,
          source: appLog.source,
          level: appLog.level,
          userId: appLog.userId,
          userEmail: users.email,
          requestId: appLog.requestId,
          method: appLog.method,
          url: appLog.url,
          status: appLog.status,
          message: appLog.message,
          detail: appLog.detail,
        })
        .from(appLog)
        .leftJoin(users, eq(appLog.userId, users.id))
        .where(and(...filters))
        .orderBy(desc(appLog.at))
        .limit(LOGS_MAX);
    }

    // Agent failures are always level error, so a warn filter excludes them.
    let runs: Parameters<typeof mergeLogEntries>[1] = [];
    if ((source === 'agent' || source === 'all') && level !== 'warn') {
      const filters: SQL[] = [
        gte(agentRuns.startedAt, from),
        or(
          eq(agentRuns.ok, false),
          and(isNull(agentRuns.endedAt), lt(agentRuns.startedAt, sql`now() - interval '1 hour'`)),
        )!,
      ];
      if (userId) filters.push(eq(agentRuns.triggeredBy, userId));
      runs = await db
        .select({
          id: agentRuns.id,
          agentSlug: agentRuns.agentSlug,
          startedAt: agentRuns.startedAt,
          endedAt: agentRuns.endedAt,
          ok: agentRuns.ok,
          summary: agentRuns.summary,
          details: agentRuns.details,
          trigger: agentRuns.trigger,
          triggeredBy: agentRuns.triggeredBy,
          userEmail: users.email,
        })
        .from(agentRuns)
        .leftJoin(users, eq(agentRuns.triggeredBy, users.id))
        .where(and(...filters))
        .orderBy(desc(agentRuns.startedAt))
        .limit(LOGS_MAX);
    }

    return { entries: mergeLogEntries(appRows, runs, LOGS_MAX) };
  });
}
