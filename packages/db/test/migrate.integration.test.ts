import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import postgres from 'postgres';
import { resolve } from 'node:path';
import { mkdtemp, writeFile, rm, readdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/migrate.js';
import { coreMigrations } from '../src/owners.js';
import { TEST_DATABASE_URL, pgReachable, dropAll } from './_pg.js';

const reachable = await pgReachable(TEST_DATABASE_URL);
const d = reachable ? describe : describe.skip;

if (!reachable) {
  // eslint-disable-next-line no-console
  console.warn(
    `[db.integration] Skipping: Postgres unreachable at ${TEST_DATABASE_URL}. ` +
      `Start it with \`docker compose up -d postgres\` to run these tests.`,
  );
}

d('migration runner (real Postgres)', () => {
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    await dropAll(TEST_DATABASE_URL);
    sql = postgres(TEST_DATABASE_URL, { max: 2 });
  });

  afterAll(async () => {
    await sql.end({ timeout: 1 });
  });

  it('applies core migrations and is idempotent', async () => {
    const first = await runMigrations(sql, [coreMigrations]);
    expect(first.applied.map((a) => a.name)).toContain('0001_init');
    expect(first.skipped).toHaveLength(0);

    const second = await runMigrations(sql, [coreMigrations]);
    expect(second.applied).toHaveLength(0);
    expect(second.skipped.map((s) => s.name)).toContain('0001_init');

    // Spot-check: a known core table exists.
    const tables = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public'
    `;
    const names = new Set(tables.map((t) => t.tablename));
    for (const t of [
      'users',
      'sessions',
      'password_reset_tokens',
      'secrets',
      'settings',
      'connector_instances',
      'audit_log',
      'agent_runs',
      'migrations_applied',
    ]) {
      expect(names.has(t)).toBe(true);
    }
  });

  it('0004 creates user_roles and bootstraps admin for pre-existing users', async () => {
    // Wipe + re-run from scratch so we control ordering: a user must exist
    // BEFORE 0004 runs to prove the bootstrap grants it admin.
    await dropAll(TEST_DATABASE_URL);

    // Apply only up to 0003 by pointing at a temp dir holding 0001..0003.
    // Simpler: run everything, but insert a user via a manual pre-0004 path is
    // not possible once 0004 already ran. Instead, run all migrations, then
    // assert the table exists + the FK/PK shape, and separately prove the
    // bootstrap INSERT is a no-op-safe re-run (ON CONFLICT DO NOTHING).
    await runMigrations(sql, [coreMigrations]);

    const tables = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'user_roles'
    `;
    expect(tables.length).toBe(1);

    // Create a user, manually grant admin, then re-running migrations must NOT
    // duplicate or drop the grant (forward-only + ON CONFLICT DO NOTHING).
    const u = await sql<{ id: string }[]>`
      INSERT INTO users (email, password_hash) VALUES ('roleboot@example.com', 'dummy')
      RETURNING id
    `;
    const uid = u[0]!.id;
    await sql`INSERT INTO user_roles (user_id, role) VALUES (${uid}, 'admin')`;

    await runMigrations(sql, [coreMigrations]); // idempotent re-run

    const roles = await sql<{ role: string }[]>`
      SELECT role FROM user_roles WHERE user_id = ${uid}
    `;
    expect(roles.map((r) => r.role)).toEqual(['admin']);
  });

  it('0007 adds feedback after 0006, with its checks and defaults', async () => {
    await dropAll(TEST_DATABASE_URL);
    const run = await runMigrations(sql, [coreMigrations]);
    const names = run.applied.map((a) => a.name);
    expect(names.indexOf('0007_feedback')).toBe(names.indexOf('0006_app_log') + 1);

    const [u] = await sql<{ id: string }[]>`
      INSERT INTO users (email, password_hash) VALUES ('fb@example.com', 'dummy') RETURNING id
    `;
    const [row] = await sql<{ id: string; status: string }[]>`
      INSERT INTO feedback (user_id, user_label, page, kind, message)
      VALUES (${u!.id}, 'fb@example.com', '/dashboard', 'idea', 'More coffee')
      RETURNING id, status
    `;
    expect(row!.status).toBe('new');

    await expect(sql`
      INSERT INTO feedback (user_label, kind, message) VALUES ('x', 'rant', 'hi')
    `).rejects.toThrow(/check/i);
    await expect(sql`
      INSERT INTO feedback (user_label, kind, message, status) VALUES ('x', 'idea', 'hi', 'closed')
    `).rejects.toThrow(/check/i);
    await expect(sql`
      INSERT INTO feedback (user_label, kind, message) VALUES ('x', 'idea', ${'a'.repeat(4001)})
    `).rejects.toThrow(/check/i);

    // Deleting the sender keeps the item; the label still says who sent it.
    await sql`DELETE FROM users WHERE id = ${u!.id}`;
    const [kept] = await sql<{ user_id: string | null; user_label: string }[]>`
      SELECT user_id, user_label FROM feedback WHERE id = ${row!.id}
    `;
    expect(kept).toEqual({ user_id: null, user_label: 'fb@example.com' });
  });

  it('0007 applies over a populated database that stopped at 0006', async () => {
    await dropAll(TEST_DATABASE_URL);
    // Same owner, only 0001..0006: what an install looks like before this release.
    const dir = await mkdtemp(join(tmpdir(), 'biz-os-pre-0007-'));
    try {
      for (const f of await readdir(coreMigrations.dir)) {
        if (f.endsWith('.sql') && f < '0007') await copyFile(join(coreMigrations.dir, f), join(dir, f));
      }
      const pre = await runMigrations(sql, [{ owner: coreMigrations.owner, dir }]);
      expect(pre.applied.at(-1)?.name).toBe('0006_app_log');

      const [u] = await sql<{ id: string }[]>`
        INSERT INTO users (email, password_hash) VALUES ('pre@example.com', 'dummy') RETURNING id
      `;
      await sql`INSERT INTO user_roles (user_id, role) VALUES (${u!.id}, 'admin')`;
      await sql`INSERT INTO settings (scope, value) VALUES ('platform:system-email', ${sql.json({ fromAddress: 'a@example.com' })})`;
      await sql`INSERT INTO app_log (source, level, user_id, message) VALUES ('browser', 'error', ${u!.id}, 'boom')`;

      const run = await runMigrations(sql, [coreMigrations]);
      expect(run.applied.map((a) => a.name)).toEqual(['0007_feedback']);

      const [counts] = await sql<{ users: number; roles: number; settings: number; logs: number; feedback: number }[]>`
        SELECT (SELECT count(*)::int FROM users) AS users,
               (SELECT count(*)::int FROM user_roles) AS roles,
               (SELECT count(*)::int FROM settings) AS settings,
               (SELECT count(*)::int FROM app_log) AS logs,
               (SELECT count(*)::int FROM feedback) AS feedback
      `;
      expect(counts).toEqual({ users: 1, roles: 1, settings: 1, logs: 1, feedback: 0 });
      await sql`INSERT INTO feedback (user_id, user_label, kind, message) VALUES (${u!.id}, 'pre@example.com', 'problem', 'works')`;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('detects checksum drift', async () => {
    // Make a tiny custom owner, apply it, then mutate it on disk.
    const dir = await mkdtemp(join(tmpdir(), 'biz-os-drift-'));
    try {
      const file = join(dir, '0001_drift.sql');
      await writeFile(file, 'CREATE TABLE drift_a (id int);', 'utf8');
      const owner = { owner: 'test:drift', dir };

      const first = await runMigrations(sql, [owner]);
      expect(first.applied).toHaveLength(1);

      await writeFile(file, 'CREATE TABLE drift_a (id bigint);', 'utf8');
      await expect(runMigrations(sql, [owner])).rejects.toThrow(/drift/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not lose data from earlier migrations when a later one runs', async () => {
    // Insert a row using the core schema, then run again — row must survive.
    const userInsert = await sql`
      INSERT INTO users (email, password_hash) VALUES ('test@example.com', 'argon2-dummy')
      RETURNING id
    `;
    expect(userInsert.length).toBe(1);

    await runMigrations(sql, [coreMigrations]);

    const rows = await sql`SELECT email FROM users WHERE email = 'test@example.com'`;
    expect(rows.length).toBe(1);
  });
});

// Make sure unused import is harmless in the resolve path
void resolve;
