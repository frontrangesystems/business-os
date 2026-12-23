/** The real SDK against a local server: what leaves the machine, and how many times. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposioSubstrate, type ComposioSubstrateError } from '../src/index.js';

type Seen = { method?: string; url?: string; body: any };
let server: Server;
let seen: Seen[];
let answer: (req: Seen, res: ServerResponse) => void;
const json = (res: ServerResponse, status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

beforeEach(async () => {
  seen = [];
  server = createServer((req: IncomingMessage, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => { const s = { method: req.method, url: req.url, body: raw ? JSON.parse(raw) : undefined }; seen.push(s); answer(s, res); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.COMPOSIO_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { delete process.env.COMPOSIO_BASE_URL; server.closeAllConnections(); await new Promise((r) => server.close(r)); });

const send = (timeoutMs?: number) => new ComposioSubstrate({ apiKey: 'ak_test' }).proxy({
  connectedAccountId: 'ca_1', method: 'POST', endpoint: 'https://graph.microsoft.com/v1.0/me/sendMail',
  query: { a: '1' }, headers: { Prefer: 'x' }, body: { subject: 'SECRET WORDS' }, timeoutMs,
});
const failure = async (p: Promise<unknown>): Promise<ComposioSubstrateError> => p.then(() => { throw new Error('should have failed'); }, (e) => e);

describe('proxy', () => {
  it('passes the request through, and the provider\'s own refusal back as its status', async () => {
    answer = (_, res) => json(res, 200, { status: 403, data: { error: { code: 'ErrorAccessDenied' } }, headers: {} });
    expect(await send()).toEqual({ status: 403, data: { error: { code: 'ErrorAccessDenied' } } });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toContain('/tools/execute/proxy');
    expect(seen[0]!.body).toEqual({
      endpoint: 'https://graph.microsoft.com/v1.0/me/sendMail', method: 'POST', connected_account_id: 'ca_1', body: { subject: 'SECRET WORDS' },
      parameters: [{ name: 'a', value: '1', type: 'query' }, { name: 'Prefer', value: 'x', type: 'header' }],
    });
  });

  it.each([500, 502, 503, 408, 409])('asks once on a %i, and says the outcome is unknown', async (status) => {
    answer = (_, res) => json(res, status, { error: { message: 'SECRET WORDS', slug: 'Oops' } });
    const e = await failure(send());
    expect(e.kind).toBe('outcome-unknown');
    await new Promise((r) => setTimeout(r, 1200));
    expect(seen).toHaveLength(1);
  });

  it('says unknown, not sent, for a 200 that isn\'t Composio\'s answer', async () => {
    for (const [type, text] of [['text/html', '<html>SECRET WORDS</html>'], ['application/json', '{}'], ['application/json', '{"status":"ok"}'], ['application/json', '{bad'], ['application/json', '']] as const) {
      answer = (_, res) => { res.writeHead(200, { 'content-type': type }); res.end(text); };
      const e = await failure(send());
      expect(e.kind).toBe('outcome-unknown');
      expect(e.message).not.toContain('SECRET');
    }
    expect(seen).toHaveLength(5);
  });

  it('logs no mail even with the client\'s debug logging on', async () => {
    process.env.COMPOSIO_LOG = 'debug';
    const said: unknown[] = [];
    const spies = (['debug', 'info', 'log', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a) => { said.push(a); }));
    try {
      answer = (_, res) => json(res, 500, { error: { message: 'SECRET WORDS' } });
      await failure(send());
      expect(JSON.stringify(said)).not.toMatch(/SECRET WORDS|ak_test/);
    } finally { delete process.env.COMPOSIO_LOG; spies.forEach((s) => s.mockRestore()); }
  });

  it('gives up on a reply that starts and then stalls', async () => {
    answer = (_, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"status":'); };
    expect((await failure(send(300))).kind).toBe('outcome-unknown');
    expect(seen).toHaveLength(1);
  });

  it('never follows a redirect', async () => {
    answer = (_, res) => { res.writeHead(307, { location: '/elsewhere' }); res.end(); };
    expect((await failure(send())).kind).toBe('outcome-unknown');
    expect(seen).toHaveLength(1);
  });

  it('asks nothing without an account, which would be the project\'s default one', async () => {
    const c = new ComposioSubstrate({ apiKey: 'ak_test' });
    for (const id of ['', ' ', undefined as unknown as string]) {
      expect((await failure(c.proxy({ connectedAccountId: id, method: 'GET', endpoint: '/me' }))).kind).toBe('connection-not-found');
      expect((await failure(c.getConnection(id))).kind).toBe('connection-not-found');
      expect((await failure(c.deleteConnection(id))).kind).toBe('connection-not-found');
    }
    expect(seen).toHaveLength(0);
  });

  it('asks once on a timeout and on a dropped connection', async () => {
    answer = () => {};
    expect((await failure(send(200))).kind).toBe('outcome-unknown');
    await new Promise((r) => setTimeout(r, 1200));
    expect(seen).toHaveLength(1);
    answer = (_, res) => res.destroy();
    expect((await failure(send())).kind).toBe('outcome-unknown');
    await new Promise((r) => setTimeout(r, 1200));
    expect(seen).toHaveLength(2);
  });

  it.each([[401, 'x', 'key-refused'], [403, 'x', 'key-refused'], [404, 'ConnectedAccount_ResourceNotFound', 'connection-not-found'], [429, 'x', 'rate-limited'], [400, 'ConnectedAccountExpired', 'connection-expired'], [401, 'ApiKeyExpired', 'key-refused'], [400, 'x', 'unknown']])('reads a %i %s as %s, without repeating the reply', async (status, slug, kind) => {
    answer = (_, res) => json(res, status, { error: { message: 'SECRET WORDS', slug } });
    const e = await failure(send());
    expect(e.kind).toBe(kind);
    expect(`${e.message} ${JSON.stringify(e)} ${String(e.cause)}`).not.toContain('SECRET');
    expect(seen).toHaveLength(1);
  });
});

describe('connections', () => {
  it('won\'t take a page from something in between for a connection', async () => {
    answer = (_, res) => json(res, 200, {});
    expect((await failure(new ComposioSubstrate({ apiKey: 'ak_test' }).getConnection('ca_1'))).kind).toBe('outcome-unknown');
  });

  it('reads one by id, and a missing one as null', async () => {
    answer = (s, res) => (s.url!.endsWith('/ca_1') ? json(res, 200, { id: 'ca_1', status: 'ACTIVE' }) : json(res, 404, { error: {} }));
    const c = new ComposioSubstrate({ apiKey: 'ak_test' });
    expect(await c.getConnection('ca_1')).toEqual({ id: 'ca_1', status: 'ACTIVE' });
    expect(await c.getConnection('ca_2')).toBeNull();
    await expect(c.deleteConnection('ca_2')).resolves.toBeUndefined();
  });
});
