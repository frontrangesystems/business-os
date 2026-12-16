import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { buildApp, SESSION_COOKIE, type AppDeps } from '../src/app.js';
import { createSecretsStore } from '../src/secrets/index.js';
import { createUser } from '../src/auth/users.js';
import { pruneAppLog } from '../src/app-log.js';
import { freshDb, pgReachable, TEST_DATABASE_URL } from './_db.js';
import { userRoles } from '@frontrangesystems/business-os-db';

const reachable = await pgReachable(TEST_DATABASE_URL);
const d = reachable ? describe : describe.skip;

if (!reachable) {
  // eslint-disable-next-line no-console
  console.warn(`[app-log.integration] Skipping: Postgres unreachable at ${TEST_DATABASE_URL}.`);
}

/**
 * App log (admin Logs page):
 *  - a server 5xx writes one app_log row (with stack); a 4xx writes none
 *  - the access log line and the stored url never carry the query string
 *  - POST /api/client-log: JSON only, validated, 16 KB cap, rate limited,
 *    anonymous allowed, user from the session cookie (never the body), 204
 *  - GET /api/logs: admin only, merges failed and stuck agent runs
 *  - pruneAppLog drops rows past 30 days
 */

const PASSWORD = 'correct-horse-battery-staple';

type App = ReturnType<typeof buildApp>;

async function loginCookie(app: App, email: string): Promise<string> {
  const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: PASSWORD } });
  const setCookie = login.headers['set-cookie'];
  const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const m = (header ?? '').match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return `${SESSION_COOKIE}=${m?.[1]}`;
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, ms = 2000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

d('app log (real Postgres)', () => {
  let env: Awaited<ReturnType<typeof freshDb>>;
  let app: App;
  let userCookie = '';
  let adminCookie = '';
  let userId = '';
  let adminId = '';
  const logLines: string[] = [];
  let ipSeq = 0;
  const nextIp = (): string => `203.0.113.${++ipSeq}`;

  const baseDeps = (): AppDeps => {
    const encryptionKey = new Uint8Array(randomBytes(32));
    return {
      db: env.db,
      secrets: createSecretsStore(env.db, encryptionKey),
      encryptionKey,
      clientSlug: 'test',
      logger: false,
      serveUi: false,
    };
  };

  const clientLog = (payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/client-log',
      headers: { 'content-type': 'application/json', 'fly-client-ip': nextIp(), ...headers },
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });

  beforeAll(async () => {
    env = await freshDb();
    const sink = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(String(chunk));
        cb();
      },
    });
    app = buildApp({
      ...baseDeps(),
      logger: { level: 'info', stream: sink } as unknown as AppDeps['logger'],
    });
    app.get('/test/boom', async () => {
      throw new Error('kaboom');
    });
    app.get('/test/unavailable', async (_req, reply) => {
      reply.code(503).send({ error: 'down' });
    });
    app.get('/test/missing', async (_req, reply) => {
      reply.code(404).send({ error: 'not_found' });
    });
    await app.ready();

    const user = await createUser(env.db, { email: 'user@example.com', password: PASSWORD });
    const admin = await createUser(env.db, { email: 'admin@example.com', password: PASSWORD });
    userId = user.id;
    adminId = admin.id;
    await env.db.insert(userRoles).values({ userId: admin.id, role: 'admin' });
    userCookie = await loginCookie(app, 'user@example.com');
    adminCookie = await loginCookie(app, 'admin@example.com');
  });

  afterAll(async () => {
    await app.close();
    await env.sql.end({ timeout: 1 });
  });

  // ---------- server capture ----------

  it('writes one server row for a thrown 500, with stack and path only', async () => {
    const r = await app.inject({ method: 'GET', url: '/test/boom?token=s3cret', headers: { cookie: userCookie } });
    expect(r.statusCode).toBe(500);
    const row = await waitFor(async () => {
      const rows = await env.sql`SELECT * FROM app_log WHERE source = 'server' AND url = '/test/boom'`;
      return rows[0];
    });
    expect(row.level).toBe('error');
    expect(row.status).toBe(500);
    expect(row.method).toBe('GET');
    expect(row.message).toBe('kaboom');
    expect(row.request_id).toBe(r.headers['x-request-id']);
    expect((row.detail as { stack: string }).stack).toMatch(/kaboom/);
    const all = await env.sql`SELECT url, message, detail::text AS d FROM app_log`;
    expect(JSON.stringify(all)).not.toContain('s3cret');
  });

  it('writes a row for a 5xx sent without an error', async () => {
    await app.inject({ method: 'GET', url: '/test/unavailable' });
    const row = await waitFor(async () => (await env.sql`SELECT * FROM app_log WHERE url = '/test/unavailable'`)[0]);
    expect(row.status).toBe(503);
    expect(row.message).toBe('GET /test/unavailable responded 503');
    expect(row.detail).toBeNull();
  });

  it('writes nothing for a 4xx', async () => {
    const r = await app.inject({ method: 'GET', url: '/test/missing' });
    expect(r.statusCode).toBe(404);
    await new Promise((res) => setTimeout(res, 150));
    const rows = await env.sql`SELECT 1 FROM app_log WHERE url = '/test/missing'`;
    expect(rows).toHaveLength(0);
  });

  it('strips the query string from the access log line', async () => {
    await app.inject({ method: 'GET', url: '/test/missing?token=reset-abc123' });
    const joined = logLines.join('');
    expect(joined).toContain('"url":"/test/missing"');
    expect(joined).not.toContain('reset-abc123');
  });

  it('caps server rows at 60 a minute per process', async () => {
    const other = buildApp(baseDeps());
    other.get('/test/storm', async () => {
      throw new Error('storm');
    });
    await other.ready();
    try {
      for (let i = 0; i < 65; i++) {
        expect((await other.inject({ method: 'GET', url: '/test/storm' })).statusCode).toBe(500);
      }
      await waitFor(async () => {
        const [row] = await env.sql`SELECT count(*)::int AS n FROM app_log WHERE url = '/test/storm'`;
        return row!.n >= 60 ? row : null;
      });
      await new Promise((res) => setTimeout(res, 150));
      const [row] = await env.sql`SELECT count(*)::int AS n FROM app_log WHERE url = '/test/storm'`;
      expect(row!.n).toBe(60);
    } finally {
      await other.close();
    }
  });

  it('still answers 500 when the log insert fails, with no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    // A db whose insert rejects (and one whose insert throws synchronously).
    const rejecting = new Proxy(env.db, {
      get(target, prop, recv) {
        if (prop === 'insert') {
          return () => ({ values: () => Promise.reject(new Error('db down')) });
        }
        return Reflect.get(target, prop, recv) as unknown;
      },
    });
    const throwing = new Proxy(env.db, {
      get(target, prop, recv) {
        if (prop === 'insert') {
          return () => {
            throw new Error('db down');
          };
        }
        return Reflect.get(target, prop, recv) as unknown;
      },
    });
    try {
      for (const db of [rejecting, throwing]) {
        const broken = buildApp({ ...baseDeps(), db });
        broken.get('/test/boom', async () => {
          throw new Error('kaboom');
        });
        await broken.ready();
        const r = await broken.inject({ method: 'GET', url: '/test/boom' });
        expect(r.statusCode).toBe(500);
        await broken.close();
      }
      await new Promise((res) => setTimeout(res, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  // ---------- POST /api/client-log ----------

  it('accepts an anonymous report: 204, empty body, row stored', async () => {
    const r = await clientLog(
      {
        message: 'Card scan failed',
        page: '/modules/thunder/scan?code=xyz',
        detail: {
          stack: 'Error: x\n at y',
          method: 'post',
          url: '/api/modules/thunder/scan?k=1',
          status: 502,
          step: 'ocr',
          fileType: 'image/jpeg',
          apiKey: 'nope',
          resetCode: 'nope',
          otp: 'nope',
          jwt: 'nope',
          bearer: 'nope',
          sessionId: 'nope',
          cookie: 'nope',
          authHeader: 'nope',
          password: 'nope',
          nested: { a: 1 },
        },
      },
      { 'user-agent': 'TestAgent/1.0' },
    );
    expect(r.statusCode).toBe(204);
    expect(r.body).toBe('');
    const [row] = await env.sql`SELECT * FROM app_log WHERE source = 'browser' AND message = 'Card scan failed'`;
    expect(row).toBeDefined();
    expect(row!.user_id).toBeNull();
    expect(row!.method).toBe('POST');
    expect(row!.url).toBe('/api/modules/thunder/scan');
    expect(row!.status).toBe(502);
    // Exactly the safe keys: secret-looking keys and nested objects are dropped.
    expect(row!.detail).toEqual({
      stack: 'Error: x\n at y',
      step: 'ocr',
      fileType: 'image/jpeg',
      page: '/modules/thunder/scan',
      userAgent: 'TestAgent/1.0',
    });
  });

  it('takes the user from the session cookie, never the body', async () => {
    const r = await clientLog({ message: 'with session', userId: adminId }, { cookie: userCookie });
    expect(r.statusCode).toBe(204);
    const [row] = await env.sql`SELECT user_id FROM app_log WHERE message = 'with session'`;
    expect(row!.user_id).toBe(userId);
  });

  it('ignores a bad session cookie and still stores the row', async () => {
    const r = await clientLog({ message: 'bad cookie' }, { cookie: `${SESSION_COOKIE}=nope` });
    expect(r.statusCode).toBe(204);
    const [row] = await env.sql`SELECT user_id FROM app_log WHERE message = 'bad cookie'`;
    expect(row!.user_id).toBeNull();
  });

  it('validates the body without echoing it', async () => {
    const empty = await clientLog({ message: '' });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toEqual({ error: 'invalid_input' });
    const wrong = await clientLog({ message: 'x', level: 'fatal' });
    expect(wrong.statusCode).toBe(400);
    const missing = await clientLog({ detail: {} });
    expect(missing.statusCode).toBe(400);
  });

  it('answers malformed JSON with invalid_input and no echo', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/client-log',
      headers: { 'content-type': 'application/json', 'fly-client-ip': nextIp() },
      payload: '{"message":"leak-me-xyz',
    });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'invalid_input' });
    expect(r.body).not.toContain('leak-me-xyz');
  });

  it('requires application/json', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/client-log',
      headers: { 'content-type': 'text/plain', 'fly-client-ip': nextIp() },
      payload: '{"message":"plain"}',
    });
    expect(r.statusCode).toBe(415);
  });

  it('caps the body at 16 KB', async () => {
    const r = await clientLog({ message: 'big', detail: { stack: 'x'.repeat(17 * 1024) } });
    expect(r.statusCode).toBe(413);
  });

  it('caps the stored message at 1000 chars', async () => {
    const r = await clientLog({ message: `long ${'y'.repeat(3000)}` });
    expect(r.statusCode).toBe(204);
    const [row] = await env.sql`SELECT length(message) AS n FROM app_log WHERE message LIKE 'long %'`;
    expect(row!.n).toBe(1000);
  });

  it('rate limits per client IP (fly-client-ip, not X-Forwarded-For)', async () => {
    const ip = '198.51.100.7';
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      // A rotating X-Forwarded-For must not buy fresh tokens.
      const r = await clientLog({ message: `burst ${i}` }, { 'fly-client-ip': ip, 'x-forwarded-for': `10.0.0.${i}` });
      codes.push(r.statusCode);
    }
    expect(codes.slice(0, 20).every((c) => c === 204)).toBe(true);
    expect(codes[20]).toBe(429);
    // Another IP is unaffected.
    expect((await clientLog({ message: 'other ip' })).statusCode).toBe(204);
  });

  it('caps all reports at 60 a minute per process', async () => {
    const other = buildApp(baseDeps());
    await other.ready();
    try {
      const codes: number[] = [];
      for (let i = 0; i < 61; i++) {
        const r = await other.inject({
          method: 'POST',
          url: '/api/client-log',
          headers: { 'content-type': 'application/json', 'fly-client-ip': `192.0.2.${i}` },
          payload: JSON.stringify({ message: `global ${i}` }),
        });
        codes.push(r.statusCode);
      }
      expect(codes.filter((c) => c === 204)).toHaveLength(60);
      expect(codes[60]).toBe(429);
    } finally {
      await other.close();
    }
  });

  // ---------- GET /api/logs ----------

  it('is admin only', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/logs' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/logs', headers: { cookie: userCookie } })).statusCode).toBe(403);
  });

  it('rejects bad filters', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/logs?since=1y', headers: { cookie: adminCookie } });
    expect(r.statusCode).toBe(400);
  });

  it('merges failed and stuck agent runs, newest first, with user email', async () => {
    await env.sql`
      INSERT INTO agent_runs (agent_slug, started_at, ended_at, ok, summary, details, trigger, triggered_by) VALUES
        ('leadgen', now() - interval '10 minutes', now() - interval '9 minutes', false, 'error: quota', '{"error":"quota"}', 'manual', ${adminId}),
        ('leadgen', now() - interval '2 hours', NULL, NULL, NULL, NULL, 'cron', NULL),
        ('leadgen', now() - interval '5 minutes', NULL, NULL, NULL, NULL, 'cron', NULL),
        ('leadgen', now() - interval '3 minutes', now(), true, 'fine', NULL, 'cron', NULL),
        ('leadgen', now() - interval '40 days', now() - interval '40 days', false, 'old', NULL, 'cron', NULL)
    `;
    const r = await app.inject({ method: 'GET', url: '/api/logs', headers: { cookie: adminCookie } });
    expect(r.statusCode).toBe(200);
    const { entries } = r.json() as {
      entries: Array<{ id: string; at: string; source: string; message: string; userEmail: string | null; detail: Record<string, unknown> | null }>;
    };
    const agents = entries.filter((e) => e.source === 'agent');
    expect(agents).toHaveLength(2);
    const failed = agents.find((e) => e.detail?.stuck === false)!;
    expect(failed.message).toBe('leadgen: error: quota');
    expect(failed.userEmail).toBe('admin@example.com');
    expect(agents.find((e) => e.detail?.stuck === true)).toBeDefined();
    expect(entries.some((e) => e.source === 'server')).toBe(true);
    expect(entries.some((e) => e.source === 'browser')).toBe(true);
    const times = entries.map((e) => new Date(e.at).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(entries.length).toBeLessThanOrEqual(500);
  });

  it('filters by source, level and user', async () => {
    const get = async (qs: string) =>
      (await app.inject({ method: 'GET', url: `/api/logs?${qs}`, headers: { cookie: adminCookie } })).json() as {
        entries: Array<{ source: string; level: string; userId: string | null }>;
      };
    expect((await get('source=agent')).entries.every((e) => e.source === 'agent')).toBe(true);
    expect((await get('source=server')).entries.every((e) => e.source === 'server')).toBe(true);
    expect((await get('level=warn')).entries).toHaveLength(0);
    const mine = await get(`userId=${userId}`);
    expect(mine.entries.length).toBeGreaterThan(0);
    expect(mine.entries.every((e) => e.userId === userId)).toBe(true);
  });

  // ---------- retention ----------

  it('prunes rows older than 30 days', async () => {
    await env.sql`
      INSERT INTO app_log (at, source, level, message) VALUES
        (now() - interval '31 days', 'server', 'error', 'ancient'),
        (now() - interval '29 days', 'server', 'error', 'recent-ish')
    `;
    const removed = await pruneAppLog(env.db);
    expect(removed).toBe(1);
    const rows = await env.sql`SELECT message FROM app_log WHERE message IN ('ancient', 'recent-ish')`;
    expect(rows.map((r) => r.message)).toEqual(['recent-ish']);
  });
});
