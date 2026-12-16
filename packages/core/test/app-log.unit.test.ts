import { describe, it, expect } from 'vitest';
import { TokenBucket, capText, mergeLogEntries, stripQuery } from '../src/app-log.js';

describe('stripQuery', () => {
  it('drops the query string and fragment', () => {
    expect(stripQuery('/reset?token=abc')).toBe('/reset');
    expect(stripQuery('/a/b#frag')).toBe('/a/b');
    expect(stripQuery('/plain')).toBe('/plain');
  });
});

describe('capText', () => {
  it('leaves short text alone and marks a cut', () => {
    expect(capText('abc', 5)).toBe('abc');
    expect(capText('abcdef', 4)).toBe('abc…');
    expect(capText('abcdef', 4)).toHaveLength(4);
  });
});

describe('TokenBucket', () => {
  it('allows capacity per window per key, then refills over time', () => {
    const b = new TokenBucket(3, 60_000);
    const t = 1_000_000;
    expect([b.take('a', t), b.take('a', t), b.take('a', t), b.take('a', t)]).toEqual([true, true, true, false]);
    // Another key has its own bucket.
    expect(b.take('b', t)).toBe(true);
    // A third of the window refills one token.
    expect(b.take('a', t + 20_000)).toBe(true);
    expect(b.take('a', t + 20_000)).toBe(false);
  });

  it('stays bounded in keys', () => {
    const b = new TokenBucket(1, 60_000, 3);
    for (let i = 0; i < 10; i++) b.take(`ip${i}`, 0);
    expect((b as unknown as { buckets: Map<string, unknown> }).buckets.size).toBeLessThanOrEqual(3);
  });
});

describe('mergeLogEntries', () => {
  const at = (m: number): Date => new Date(Date.UTC(2026, 11, 16, 12, m));
  const app = (id: number, m: number, source: 'browser' | 'server') => ({
    id,
    at: at(m),
    source,
    level: 'error' as const,
    userId: null,
    userEmail: null,
    requestId: `r${id}`,
    method: 'GET',
    url: '/x',
    status: 500,
    message: `m${id}`,
    detail: { stack: 's' },
  });
  const run = (id: string, m: number, ended: boolean) => ({
    id,
    agentSlug: 'leadgen',
    startedAt: at(m),
    endedAt: ended ? at(m + 1) : null,
    ok: ended ? false : null,
    summary: ended ? 'error: boom' : null,
    details: ended ? { error: 'boom' } : null,
    trigger: 'manual',
    triggeredBy: 'u1',
    userEmail: 'a@example.com',
  });

  it('interleaves sources newest first and caps the length', () => {
    const out = mergeLogEntries(
      [app(1, 10, 'server'), app(2, 30, 'browser')],
      [run('a', 20, true), run('b', 40, false)],
      3,
    );
    expect(out.map((e) => e.id)).toEqual(['run:b', 'app:2', 'run:a']);
  });

  it('shapes agent runs: failed vs stuck, run link, user email', () => {
    const [stuck, failed] = mergeLogEntries([], [run('a', 20, true), run('b', 40, false)], 10);
    expect(stuck).toMatchObject({
      source: 'agent',
      level: 'error',
      url: '/runs/b',
      userEmail: 'a@example.com',
      detail: { stuck: true, agentSlug: 'leadgen' },
    });
    expect(stuck!.message).toMatch(/never finished/);
    expect(failed).toMatchObject({ message: 'leadgen: error: boom', detail: { stuck: false, error: 'boom' } });
  });
});
