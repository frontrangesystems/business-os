import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { auditLog, passwordResetTokens, settings, userRoles } from '@frontrangesystems/business-os-db';
import { freshDb, pgReachable, TEST_DATABASE_URL } from './_db.js';

// Resend is mocked so nothing leaves the machine; everything else (secrets,
// settings, routes) runs against real Postgres.
const sendMock = vi.fn();
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation((key: string) => ({
    emails: { send: (msg: unknown) => sendMock(key, msg) },
  })),
}));

const { buildApp, SESSION_COOKIE } = await import('../src/app.js');
const { createSecretsStore } = await import('../src/secrets/index.js');
const { createUser } = await import('../src/auth/users.js');
const {
  resolveSystemEmailConfig,
  sendPasswordResetEmail,
  sendInviteEmail,
  DEFAULT_FROM_ADDRESS,
} = await import('../src/system-email.js');

const reachable = await pgReachable(TEST_DATABASE_URL);
const d = reachable ? describe : describe.skip;

d('system email', () => {
  let env: Awaited<ReturnType<typeof freshDb>>;
  let deps: { db: typeof env.db; secrets: ReturnType<typeof createSecretsStore> };
  let app: ReturnType<typeof buildApp>;
  let adminCookie: string;
  let userCookie: string;

  async function login(email: string): Promise<string> {
    const r = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: 'correct-horse-battery-staple' } });
    const h = r.headers['set-cookie'];
    const m = (Array.isArray(h) ? h[0] : h ?? '').match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
    return `${SESSION_COOKIE}=${m?.[1]}`;
  }

  beforeAll(async () => {
    env = await freshDb();
    deps = { db: env.db, secrets: createSecretsStore(env.db, new Uint8Array(randomBytes(32))) };
    app = buildApp({ ...deps, encryptionKey: new Uint8Array(randomBytes(32)), clientSlug: 'test', issuer: 'Thunder', logger: false, serveUi: false });
    await app.ready();
    const admin = await createUser(env.db, { email: 'admin@example.com', password: 'correct-horse-battery-staple' });
    await env.db.insert(userRoles).values({ userId: admin.id, role: 'admin' });
    await createUser(env.db, { email: 'user@example.com', password: 'correct-horse-battery-staple' });
    adminCookie = await login('admin@example.com');
    userCookie = await login('user@example.com');
  });

  afterAll(async () => {
    await app.close();
    await env.sql.end({ timeout: 1 });
  });

  beforeEach(async () => {
    sendMock.mockReset().mockResolvedValue({ data: { id: 'fake-id' }, error: null });
    vi.unstubAllEnvs();
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('FROM_EMAIL', '');
    await deps.secrets.delete('platform:resend', 'api_key');
    await env.db.delete(settings).where(eq(settings.scope, 'platform:system-email'));
  });

  describe('resolveSystemEmailConfig', () => {
    it('has no key and the default From when nothing is set', async () => {
      expect(await resolveSystemEmailConfig(deps)).toEqual({
        apiKey: null, keySource: null, fromAddress: DEFAULT_FROM_ADDRESS, fromSource: 'default',
      });
    });

    it('defaults From to noreply@updates.frontrangesystems.com', () => {
      expect(DEFAULT_FROM_ADDRESS).toBe('noreply@updates.frontrangesystems.com');
    });

    it('falls back to env', async () => {
      vi.stubEnv('RESEND_API_KEY', 'env-key');
      vi.stubEnv('FROM_EMAIL', 'env@example.com');
      expect(await resolveSystemEmailConfig(deps)).toEqual({
        apiKey: 'env-key', keySource: 'env', fromAddress: 'env@example.com', fromSource: 'env',
      });
    });

    it('prefers the DB over env', async () => {
      vi.stubEnv('RESEND_API_KEY', 'env-key');
      vi.stubEnv('FROM_EMAIL', 'env@example.com');
      await deps.secrets.put('platform:resend', 'api_key', 'db-key');
      await env.db.insert(settings).values({ scope: 'platform:system-email', value: { fromAddress: 'db@example.com' } });
      expect(await resolveSystemEmailConfig(deps)).toEqual({
        apiKey: 'db-key', keySource: 'db', fromAddress: 'db@example.com', fromSource: 'db',
      });
    });
  });

  describe('sending', () => {
    it('does not call Resend without a key', async () => {
      await expect(sendPasswordResetEmail(deps, 'u@example.com', 'https://x/reset?token=1')).resolves.toBe(false);
      expect(sendMock).not.toHaveBeenCalled();
    });

    it('sends a reset with the saved key and From, read at send time', async () => {
      await deps.secrets.put('platform:resend', 'api_key', 'db-key');
      await env.db.insert(settings).values({ scope: 'platform:system-email', value: { fromAddress: 'db@example.com' } });
      await sendPasswordResetEmail(deps, 'u@example.com', 'https://x/reset?token=1');
      const [key, msg] = sendMock.mock.calls[0] as [string, Record<string, string>];
      expect(key).toBe('db-key');
      expect(msg.from).toBe('db@example.com');
      expect(msg.to).toBe('u@example.com');
      expect(msg.subject).toBe('Reset your password');
      expect(msg.html).toContain('https://x/reset?token=1');
    });

    it('throws with the Resend error as cause, not in the message', async () => {
      vi.stubEnv('RESEND_API_KEY', 'env-key');
      sendMock.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'bad u@example.com' } });
      const err = await sendPasswordResetEmail(deps, 'u@example.com', 'https://x').catch((e: Error) => e);
      expect((err as Error).message).not.toContain('u@example.com');
      expect((err as Error & { cause: { name: string } }).cause.name).toBe('validation_error');
    });

    it('sends an invite, not a reset, naming the app', async () => {
      vi.stubEnv('RESEND_API_KEY', 'env-key');
      await sendInviteEmail(deps, 'new@example.com', 'https://x/reset?token=2', 'Thunder');
      const [, msg] = sendMock.mock.calls[0] as [string, Record<string, string>];
      expect(msg.subject).toBe("You've been invited to Thunder");
      expect(msg.html).toContain('https://x/reset?token=2');
      expect(msg.html).not.toContain('You requested a password reset');
    });

    it('forgot password sends with the saved key', async () => {
      await deps.secrets.put('platform:resend', 'api_key', 'db-key');
      const r = await app.inject({ method: 'POST', url: '/auth/password-reset/request', payload: { email: 'user@example.com' } });
      expect(r.statusCode).toBe(200);
      const [key, msg] = sendMock.mock.calls[0] as [string, Record<string, string>];
      expect(key).toBe('db-key');
      expect(msg.subject).toBe('Reset your password');
      expect(msg.html).toContain('expires in 15 minutes');
    });

    it('creating a user without a key says no invite went out', async () => {
      const r = await app.inject({
        method: 'POST', url: '/api/users', headers: { cookie: adminCookie },
        payload: { email: 'uninvited@example.com', roles: [] },
      });
      expect(r.statusCode).toBe(201);
      expect(r.json().inviteSent).toBe(false);
      expect(sendMock).not.toHaveBeenCalled();
    });

    it('creating a user sends the invite', async () => {
      await deps.secrets.put('platform:resend', 'api_key', 'db-key');
      const r = await app.inject({
        method: 'POST', url: '/api/users', headers: { cookie: adminCookie },
        payload: { email: 'invitee@example.com', displayName: 'Invitee', roles: [] },
      });
      expect(r.statusCode).toBe(201);
      expect(r.json().inviteSent).toBe(true);
      const [, msg] = sendMock.mock.calls[0] as [string, Record<string, string>];
      expect(msg.to).toBe('invitee@example.com');
      expect(msg.html).toContain('expires in 72 hours');
      const [tok] = await env.db.select().from(passwordResetTokens).orderBy(desc(passwordResetTokens.createdAt)).limit(1);
      const hours = (tok!.expiresAt.getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(71);
      expect(hours).toBeLessThanOrEqual(72);
      expect(msg.subject).toBe("You've been invited to Thunder");
      expect(msg.html).toMatch(/\/reset\?token=/);
    });
  });

  describe('routes', () => {
    it('are admin only', async () => {
      for (const [method, url] of [['GET', '/api/platform/system-email'], ['PUT', '/api/platform/system-email'], ['POST', '/api/platform/system-email/test']] as const) {
        const r = await app.inject({ method, url, headers: { cookie: userCookie }, payload: {} });
        expect(r.statusCode).toBe(403);
      }
    });

    it('saves, reports and clears, never returning the key', async () => {
      vi.stubEnv('FROM_EMAIL', 'env@example.com');
      const put = await app.inject({
        method: 'PUT', url: '/api/platform/system-email', headers: { cookie: adminCookie },
        payload: { apiKey: ' re_secret_123 ', fromAddress: 'noreply@updates.example.com' },
      });
      expect(put.statusCode).toBe(200);
      const get = await app.inject({ method: 'GET', url: '/api/platform/system-email', headers: { cookie: adminCookie } });
      expect(get.json()).toEqual({ keyConfigured: true, keySource: 'db', fromAddress: 'noreply@updates.example.com', fromSource: 'db' });
      expect(get.body).not.toContain('re_secret_123');
      expect(await deps.secrets.get('platform:resend', 'api_key')).toBe('re_secret_123');

      // An omitted field is left alone.
      await app.inject({ method: 'PUT', url: '/api/platform/system-email', headers: { cookie: adminCookie }, payload: { fromAddress: 'b@example.com' } });
      expect((await resolveSystemEmailConfig(deps)).apiKey).toBe('re_secret_123');

      const clear = await app.inject({
        method: 'PUT', url: '/api/platform/system-email', headers: { cookie: adminCookie },
        payload: { apiKey: null, fromAddress: null },
      });
      expect(clear.statusCode).toBe(200);
      const after = await app.inject({ method: 'GET', url: '/api/platform/system-email', headers: { cookie: adminCookie } });
      expect(after.json()).toEqual({ keyConfigured: false, keySource: null, fromAddress: 'env@example.com', fromSource: 'env' });
    });

    it('clearing the key falls back to RESEND_API_KEY', async () => {
      vi.stubEnv('RESEND_API_KEY', 'env-key');
      await deps.secrets.put('platform:resend', 'api_key', 'db-key');
      await app.inject({ method: 'PUT', url: '/api/platform/system-email', headers: { cookie: adminCookie }, payload: { apiKey: null } });
      const r = await app.inject({ method: 'GET', url: '/api/platform/system-email', headers: { cookie: adminCookie } });
      expect(r.json()).toMatchObject({ keyConfigured: true, keySource: 'env' });
    });

    it('rejects a From that is not an email and an empty key', async () => {
      for (const payload of [{ fromAddress: 'not-an-email' }, { apiKey: '   ' }]) {
        const r = await app.inject({ method: 'PUT', url: '/api/platform/system-email', headers: { cookie: adminCookie }, payload });
        expect(r.statusCode).toBe(400);
      }
    });

    it('audits writes without values', async () => {
      await app.inject({ method: 'PUT', url: '/api/platform/system-email', headers: { cookie: adminCookie }, payload: { apiKey: 're_audit_me' } });
      const rows = await env.db.select().from(auditLog);
      expect(rows.some((r) => r.action === 'admin.platform.system_email.api_key.update')).toBe(true);
      expect(JSON.stringify(rows)).not.toContain('re_audit_me');
    });

    it('test sends only to the signed-in admin', async () => {
      const none = await app.inject({ method: 'POST', url: '/api/platform/system-email/test', headers: { cookie: adminCookie }, payload: { to: 'attacker@example.com' } });
      expect(none.statusCode).toBe(409);

      await deps.secrets.put('platform:resend', 'api_key', 'db-key');
      const ok = await app.inject({ method: 'POST', url: '/api/platform/system-email/test', headers: { cookie: adminCookie }, payload: { to: 'attacker@example.com' } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ ok: true, sentTo: 'admin@example.com' });
      const [, msg] = sendMock.mock.calls[0] as [string, Record<string, string>];
      expect(msg.to).toBe('admin@example.com');
    });

    it('test reports a Resend failure by name only', async () => {
      await deps.secrets.put('platform:resend', 'api_key', 'db-key');
      sendMock.mockResolvedValue({ data: null, error: { name: 'invalid_from_address', message: 'admin@example.com bad' } });
      const r = await app.inject({ method: 'POST', url: '/api/platform/system-email/test', headers: { cookie: adminCookie } });
      expect(r.statusCode).toBe(502);
      expect(r.json().hint).toContain('invalid_from_address');
      expect(r.body).not.toContain('admin@example.com bad');
    });
  });
});
