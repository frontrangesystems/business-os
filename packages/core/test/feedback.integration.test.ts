import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { desc, eq, like } from 'drizzle-orm';
import { auditLog, feedback, settings, userRoles, users } from '@frontrangesystems/business-os-db';
import { freshDb, pgReachable, TEST_DATABASE_URL } from './_db.js';

// Resend is mocked so nothing leaves the machine; everything else (settings,
// routes, the feedback table) runs against real Postgres.
const sendMock = vi.fn();
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation((key: string) => ({
    emails: { send: (msg: unknown) => sendMock(key, msg) },
  })),
}));

const { buildApp, SESSION_COOKIE } = await import('../src/app.js');
const { createSecretsStore } = await import('../src/secrets/index.js');
const { createUser } = await import('../src/auth/users.js');
const { feedbackContract } = await import('@frontrangesystems/business-os-api-contract');

const reachable = await pgReachable(TEST_DATABASE_URL);
const d = reachable ? describe : describe.skip;

if (!reachable) {
  // eslint-disable-next-line no-console
  console.warn(`[feedback.integration] Skipping: Postgres unreachable at ${TEST_DATABASE_URL}.`);
}

/**
 * Feedback:
 *  - POST /api/feedback: signed in only, validated, 201 { id }, user_label from
 *    the user's name (else email), page without its query string, ~10/hour
 *    per user, audit row without the message
 *  - GET / PATCH: admin only; PATCH writes an audit row without the text
 *  - the notify email goes out only when platform:feedback has an address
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

d('feedback (real Postgres)', () => {
  let env: Awaited<ReturnType<typeof freshDb>>;
  let app: App;
  let userCookie = '';
  let adminCookie = '';
  let namedCookie = '';
  let spamCookie = '';
  let evilCookie = '';

  const post = (cookie: string, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie, ...headers }, payload: payload as object });

  beforeAll(async () => {
    env = await freshDb();
    const encryptionKey = new Uint8Array(randomBytes(32));
    const secrets = createSecretsStore(env.db, encryptionKey);
    app = buildApp({ db: env.db, secrets, encryptionKey, clientSlug: 'test', logger: false, serveUi: false });
    await app.ready();
    const admin = await createUser(env.db, { email: 'admin@example.com', password: PASSWORD });
    await env.db.insert(userRoles).values({ userId: admin.id, role: 'admin' });
    await createUser(env.db, { email: 'bob@example.com', password: PASSWORD });
    const named = await createUser(env.db, { email: 'chrea@example.com', password: PASSWORD });
    await env.db.update(users).set({ displayName: 'Chrea' }).where(eq(users.id, named.id));
    await createUser(env.db, { email: 'spam@example.com', password: PASSWORD });
    const evil = await createUser(env.db, { email: 'eve@example.com', password: PASSWORD });
    await env.db.update(users).set({ displayName: '<img src=x onerror=alert(1)>Eve' }).where(eq(users.id, evil.id));
    adminCookie = await loginCookie(app, 'admin@example.com');
    userCookie = await loginCookie(app, 'bob@example.com');
    namedCookie = await loginCookie(app, 'chrea@example.com');
    spamCookie = await loginCookie(app, 'spam@example.com');
    evilCookie = await loginCookie(app, 'eve@example.com');
  });

  afterAll(async () => {
    await app?.close();
    await env?.sql.end({ timeout: 1 });
  });

  beforeEach(async () => {
    sendMock.mockReset().mockResolvedValue({ data: { id: 'fake-id' }, error: null });
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubEnv('PUBLIC_URL', 'https://os.example.com');
    await env.db.delete(settings).where(eq(settings.scope, 'platform:feedback'));
  });

  it('needs a session', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/feedback', payload: { kind: 'idea', message: 'hi' } });
    expect(r.statusCode).toBe(401);
  });

  it('rejects a bad kind, an empty message and one over 4000 chars', async () => {
    for (const payload of [
      { kind: 'rant', message: 'hi' },
      { kind: 'idea', message: '   ' },
      { kind: 'problem', message: 'a'.repeat(4001) },
      { kind: 'idea' },
    ]) {
      const r = await post(userCookie, payload);
      expect(r.statusCode).toBe(400);
    }
    expect(await env.db.select().from(feedback)).toHaveLength(0);
  });

  it('accepts only an in-app path as the page', async () => {
    for (const page of ['javascript:alert(1)', '//evil.com', 'https://x', '/\\evil.com', '/\t/evil.com', 'dashboard']) {
      const r = await post(userCookie, { kind: 'problem', message: 'hi', page });
      expect(r.statusCode, page).toBe(400);
    }
    expect(await env.db.select().from(feedback)).toHaveLength(0);
  });

  it('accepts a message of exactly 4000 characters', async () => {
    expect(feedbackContract.FEEDBACK_MESSAGE_MAX).toBe(4000);
    const r = await post(userCookie, { kind: 'idea', message: 'a'.repeat(4000) });
    expect(r.statusCode).toBe(201);
    await env.db.delete(feedback);
  });

  it("the contract's kinds and statuses match the table's", () => {
    expect([...feedback.kind.enumValues]).toEqual([...feedbackContract.FEEDBACK_KINDS]);
    expect([...feedback.status.enumValues]).toEqual([...feedbackContract.FEEDBACK_STATUSES]);
  });

  it('stores an item: 201 { id }, email as label, path only, version and user agent', async () => {
    const r = await post(
      userCookie,
      { kind: 'problem', message: '  The quote total is wrong  ', page: '/modules/pricing/quote?token=secret#x', version: '0.0.31' },
      { 'user-agent': 'TestPhone/1.0' },
    );
    expect(r.statusCode).toBe(201);
    const { id } = r.json() as { id: number };
    expect(typeof id).toBe('number');

    const [row] = await env.db.select().from(feedback).where(eq(feedback.id, id));
    expect(row).toMatchObject({
      userLabel: 'bob@example.com',
      page: '/modules/pricing/quote',
      kind: 'problem',
      message: 'The quote total is wrong',
      status: 'new',
      adminNote: null,
      detail: { version: '0.0.31', userAgent: 'TestPhone/1.0' },
    });

    const [a] = await env.db.select().from(auditLog).where(eq(auditLog.action, 'feedback.create')).orderBy(desc(auditLog.at)).limit(1);
    expect(a?.meta).toEqual({ feedbackId: id, kind: 'problem' });
    expect(JSON.stringify(a?.meta)).not.toContain('quote total');
  });

  it("labels the item with the user's name when they have one", async () => {
    const r = await post(namedCookie, { kind: 'idea', message: 'Dark mode please' });
    expect(r.statusCode).toBe(201);
    const [row] = await env.db.select().from(feedback).where(eq(feedback.id, (r.json() as { id: number }).id));
    expect(row?.userLabel).toBe('Chrea');
  });

  it('rate limits each user to about 10 an hour, without touching other users', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await post(spamCookie, { kind: 'idea', message: `idea ${i}` })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 201)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    // Another user still gets through.
    expect((await post(namedCookie, { kind: 'idea', message: 'still me' })).statusCode).toBe(201);
  });

  it('GET and PATCH are admin only', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/feedback' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/feedback', headers: { cookie: userCookie } })).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'PATCH', url: '/api/feedback/1', headers: { cookie: userCookie }, payload: { status: 'done' } })).statusCode,
    ).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/platform/feedback', headers: { cookie: userCookie } })).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'PUT', url: '/api/platform/feedback', headers: { cookie: userCookie }, payload: { notifyEmail: 'x@example.com' } })).statusCode,
    ).toBe(403);
  });

  it('GET lists newest first and filters by kind and status', async () => {
    const all = await app.inject({ method: 'GET', url: '/api/feedback', headers: { cookie: adminCookie } });
    expect(all.statusCode).toBe(200);
    const items = (all.json() as { items: Array<{ id: number; kind: string; userEmail: string | null }> }).items;
    expect(items.length).toBeGreaterThan(2);
    const ids = items.map((i) => i.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(items.find((i) => i.kind === 'problem')?.userEmail).toBe('bob@example.com');

    const problems = await app.inject({ method: 'GET', url: '/api/feedback?kind=problem', headers: { cookie: adminCookie } });
    expect((problems.json() as { items: Array<{ kind: string }> }).items.every((i) => i.kind === 'problem')).toBe(true);

    const done = await app.inject({ method: 'GET', url: '/api/feedback?status=done', headers: { cookie: adminCookie } });
    expect((done.json() as { items: unknown[] }).items).toHaveLength(0);

    const bad = await app.inject({ method: 'GET', url: '/api/feedback?status=closed', headers: { cookie: adminCookie } });
    expect(bad.statusCode).toBe(400);
  });

  it('PATCH changes status and note, and audits it without the text', async () => {
    const [row] = await env.db.select().from(feedback).where(eq(feedback.kind, 'problem')).limit(1);
    const r = await app.inject({
      method: 'PATCH',
      url: `/api/feedback/${row!.id}`,
      headers: { cookie: adminCookie },
      payload: { status: 'planned', adminNote: 'Rounding in the tax line; fix next week' },
    });
    expect(r.statusCode).toBe(200);
    expect((r.json() as { item: { status: string; adminNote: string } }).item).toMatchObject({
      status: 'planned',
      adminNote: 'Rounding in the tax line; fix next week',
    });

    const [a] = await env.db.select().from(auditLog).where(eq(auditLog.action, 'feedback.update')).orderBy(desc(auditLog.at)).limit(1);
    expect(a?.meta).toEqual({ feedbackId: row!.id, from: 'new', to: 'planned', noteChanged: true });
    expect(a?.userId).not.toBeNull();
    const meta = JSON.stringify(a?.meta);
    expect(meta).not.toContain('Rounding');
    expect(meta).not.toContain('quote total');

    // An empty note clears it.
    const clear = await app.inject({ method: 'PATCH', url: `/api/feedback/${row!.id}`, headers: { cookie: adminCookie }, payload: { adminNote: '' } });
    expect((clear.json() as { item: { adminNote: string | null } }).item.adminNote).toBeNull();

    for (const [url, payload] of [
      [`/api/feedback/${row!.id}`, {}],
      [`/api/feedback/${row!.id}`, { status: 'closed' }],
      ['/api/feedback/abc', { status: 'done' }],
    ] as const) {
      expect((await app.inject({ method: 'PATCH', url, headers: { cookie: adminCookie }, payload })).statusCode).toBe(400);
    }
    expect(
      (await app.inject({ method: 'PATCH', url: '/api/feedback/999999', headers: { cookie: adminCookie }, payload: { status: 'done' } })).statusCode,
    ).toBe(404);
  });

  it('PATCH rejects a note over the max', async () => {
    const [row] = await env.db.select().from(feedback).limit(1);
    const r = await app.inject({
      method: 'PATCH', url: `/api/feedback/${row!.id}`, headers: { cookie: adminCookie },
      payload: { adminNote: 'n'.repeat(feedbackContract.FEEDBACK_NOTE_MAX + 1) },
    });
    expect(r.statusCode).toBe(400);
    const ok = await app.inject({
      method: 'PATCH', url: `/api/feedback/${row!.id}`, headers: { cookie: adminCookie },
      payload: { adminNote: 'n'.repeat(feedbackContract.FEEDBACK_NOTE_MAX) },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('concurrent status changes each audit the transition they made', async () => {
    const [row] = await env.db.insert(feedback).values({ userLabel: 'x', kind: 'idea', message: 'race' }).returning();
    const targets = ['planned', 'doing', 'done', 'wont'] as const;
    const results = await Promise.all(
      targets.map((status) =>
        app.inject({ method: 'PATCH', url: `/api/feedback/${row!.id}`, headers: { cookie: adminCookie }, payload: { status } }),
      ),
    );
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    const audits = (await env.db.select().from(auditLog).where(eq(auditLog.action, 'feedback.update')))
      .map((a) => a.meta as { feedbackId: number; from: string; to: string })
      .filter((m) => m.feedbackId === row!.id);
    expect(audits).toHaveLength(4);
    // The transitions form one chain from 'new' to the final status: each
    // 'from' is exactly one earlier 'to' (or 'new'), with no two sharing a 'from'.
    const froms = audits.map((a) => a.from);
    expect(new Set(froms).size).toBe(4);
    expect(froms).toContain('new');
    const [final] = await env.db.select().from(feedback).where(eq(feedback.id, row!.id));
    const tos = audits.map((a) => a.to);
    expect(tos).toContain(final!.status);
    expect(froms.filter((f) => f !== 'new').every((f) => tos.includes(f as (typeof targets)[number]))).toBe(true);
    expect(froms).not.toContain(final!.status);
  });

  it('sends no email when no notify address is saved', async () => {
    const r = await post(userCookie, { kind: 'idea', message: 'No one hears this' });
    expect(r.statusCode).toBe(201);
    await new Promise((res) => setTimeout(res, 200));
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('emails the saved address about each new item', async () => {
    const put = await app.inject({
      method: 'PUT', url: '/api/platform/feedback', headers: { cookie: adminCookie }, payload: { notifyEmail: 'matt@example.com' },
    });
    expect(put.statusCode).toBe(200);
    const get = await app.inject({ method: 'GET', url: '/api/platform/feedback', headers: { cookie: adminCookie } });
    expect(get.json()).toEqual({ notifyEmail: 'matt@example.com' });

    const long = `The <b>calendar</b> page shows yesterday's jobs on today and that is confusing everyone`;
    const r = await post(namedCookie, { kind: 'problem', message: long, page: '/modules/cal?d=1' });
    expect(r.statusCode).toBe(201);

    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    const [key, msg] = sendMock.mock.calls[0] as [string, { to: string; subject: string; html: string }];
    expect(key).toBe('re_test');
    expect(msg.to).toBe('matt@example.com');
    expect(msg.subject).toBe(`Feedback from Chrea: ${long.slice(0, 60)}…`);
    expect(msg.html).toContain('Something&#39;s wrong');
    expect(msg.html).toContain('/modules/cal');
    expect(msg.html).not.toContain('d=1');
    expect(msg.html).toContain('&lt;b&gt;calendar&lt;/b&gt;');
    expect(msg.html).toContain('https://os.example.com/feedback');

    const audits = await env.db.select().from(auditLog).where(like(auditLog.action, 'admin.platform.feedback.notify.%'));
    expect(audits.map((a) => a.action)).toContain('admin.platform.feedback.notify.update');
  });

  it('escapes the user label and the page in the email', async () => {
    await app.inject({ method: 'PUT', url: '/api/platform/feedback', headers: { cookie: adminCookie }, payload: { notifyEmail: 'matt@example.com' } });
    const r = await post(evilCookie, { kind: 'idea', message: 'hello', page: '/a/<script>x</script>' });
    expect(r.statusCode).toBe(201);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    const [, msg] = sendMock.mock.calls[0] as [string, { html: string }];
    expect(msg.html).not.toContain('<img');
    expect(msg.html).not.toContain('<script>');
    expect(msg.html).toContain('&lt;img src=x onerror=alert(1)&gt;Eve');
    expect(msg.html).toContain('/a/&lt;script&gt;x&lt;/script&gt;');
  });

  it('a failed send never fails the POST', async () => {
    await app.inject({ method: 'PUT', url: '/api/platform/feedback', headers: { cookie: adminCookie }, payload: { notifyEmail: 'matt@example.com' } });
    sendMock.mockRejectedValue(new Error('resend down'));
    const r = await post(userCookie, { kind: 'idea', message: 'Still saved' });
    expect(r.statusCode).toBe(201);
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalled());
  });

  it('PUT validates and clears the notify address', async () => {
    const bad = await app.inject({ method: 'PUT', url: '/api/platform/feedback', headers: { cookie: adminCookie }, payload: { notifyEmail: 'nope' } });
    expect(bad.statusCode).toBe(400);
    await app.inject({ method: 'PUT', url: '/api/platform/feedback', headers: { cookie: adminCookie }, payload: { notifyEmail: 'matt@example.com' } });
    await app.inject({ method: 'PUT', url: '/api/platform/feedback', headers: { cookie: adminCookie }, payload: { notifyEmail: null } });
    const get = await app.inject({ method: 'GET', url: '/api/platform/feedback', headers: { cookie: adminCookie } });
    expect(get.json()).toEqual({ notifyEmail: null });
  });
});
