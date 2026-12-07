# Secret key rotation — admin-rotatable data key (envelope encryption)

**Date:** 2026-12-07. **Status:** Proposed — **DEFERRED, do not build yet** (Matt, 2026-12-07: "hold off for now, but document it").

**Amends a locked decision.** `CLAUDE.md` → Secrets currently reads: *"libsodium `crypto_secretbox` at rest in the DB. Key from env (`SECRETS_KEY`)."* This spec changes **how the key is managed** (env key becomes a KEK that wraps a DB-stored data key), not the algorithm. The locked table must not be edited until this is approved for build.

## Problem

Secrets at rest are encrypted with a single 32-byte key read from the `SECRETS_KEY` env var (`packages/core/src/secrets/index.ts` → `loadSecretsKey`). On Fly, that env value is a deploy-time secret. **Rotating it requires `fly secrets set` + a machine restart (redeploy).**

Matt's constraint (2026-12-07): *"we can't do true secrets because that requires a redeploy. an admin needs to be able to rotate the key."* Key rotation is routine security hygiene (e.g. an admin leaves, a key is suspected leaked). An operator must be able to rotate the key that protects connector tokens **from the settings UI, with no redeploy**.

Today there is no rotation path at all: the code comment on `SecretsDecryptError` even warns that rotating `SECRETS_KEY` without re-encrypting stored secrets bricks every stored value. Rotation is currently a manual, dangerous, redeploy-bound operation.

## Goal

- An operator can **rotate the active data key from the settings UI**, no redeploy, no file change.
- Rotation re-encrypts all stored secrets from the old key version to the new one, with zero data loss and no downtime for reads.
- Preserve **defense-in-depth**: a DB dump on its own must not reveal any plaintext secret.
- Fully audited (every rotation is an audit-log row) and observable.

## Non-goals

- Not changing the cipher (stays libsodium `crypto_secretbox_easy`, XSalsa20 + Poly1305).
- Not an HSM / external KMS integration. (Noted as a future option; out of scope here.)
- Not per-secret / per-tenant keys — single active data key per install (single-tenant stays locked).

## Design — two-tier key hierarchy (envelope encryption)

The single env key splits into two roles:

| Tier | Name | Where it lives | Who rotates it | Rotation cost |
|---|---|---|---|---|
| **KEK** (key-encrypting key) | root of trust | `SECRETS_KEY` env var (unchanged location) | rare / break-glass | redeploy (`fly secrets set` + restart) |
| **DEK** (data-encryption key) | the working key | DB, **stored wrapped under the KEK** | operator, any time | **none — runtime only** |

- The **KEK never encrypts secrets directly.** It only wraps/unwraps the DEK.
- The **DEK encrypts every actual secret** (connector tokens, system email keys, etc.).
- Because the DEK is stored *wrapped* (sealed under the KEK), a DB dump alone is useless without the env KEK — defense-in-depth is preserved, same threat model as today.
- "The key an admin rotates" = the DEK. That's fully runtime. The env KEK stays a rarely-touched break-glass root.

### Why not just move the key into the DB?

If the only key lived in the DB in plaintext, a leaked DB = every connector token in the clear, which defeats the entire reason for encrypting at rest. The KEK-in-env layer is what keeps the DB dump worthless on its own. That's the whole point of keeping *a* key in env; we just stop using it as the key that has to rotate.

## Data model

New table `secret_keys` (core-owned, `@frontrangesystems/business-os-db`):

```ts
export const secretKeys = pgTable('secret_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  version: integer('version').notNull(),        // monotonic; 1, 2, 3, ...
  wrappedDek: text('wrapped_dek').notNull(),     // DEK sealed under the KEK, base64
  wrapNonce: text('wrap_nonce').notNull(),       // nonce for the wrap, base64
  status: text('status').notNull(),              // 'active' | 'retiring' | 'retired'
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp('retired_at', { withTimezone: true }),
}, (t) => ({
  versionUniq: uniqueIndex('secret_keys_version_uniq').on(t.version),
}));
```

Extend the existing `secrets` table (`packages/db/src/schema.ts:141`) with a key-version tag:

```ts
keyVersion: integer('key_version').notNull().default(1), // which DEK version sealed this row
```

Exactly one `secret_keys` row is `active` at a time. During a rotation, the old version is `retiring` until every `secrets` row has been re-encrypted off it, then it becomes `retired` (wrapped DEK kept for audit/forensics, or hard-deleted — see open question).

## Flows

### Boot
1. Load KEK from `SECRETS_KEY` env (unchanged `loadSecretsKey`).
2. If `secret_keys` is empty (fresh install / first boot after this ships): generate a random 32-byte DEK, wrap it under the KEK, insert as `version=1, status=active`. Existing `secrets` rows default to `key_version=1` — **but** they were encrypted directly under the old `SECRETS_KEY`. See **Migration** below.
3. Load the active DEK: fetch the `active` row, unwrap `wrappedDek` with the KEK, hold the raw DEK in memory. All `SecretsStore` seal/open uses the DEK, not the KEK.

### Read (`SecretsStore.get`)
- Look up the row, read its `key_version`, unwrap that version's DEK (cache unwrapped DEKs in memory keyed by version), decrypt. This lets reads keep working mid-rotation while both old and new versions coexist.

### Write (`SecretsStore.put`)
- Always seal under the **active** DEK and stamp the row's `key_version` with the active version.

### Rotate (operator action, settings UI → admin route)
1. Generate a new random DEK, wrap under the KEK, insert `version = max+1, status='active'`; flip the previous active row to `status='retiring'`.
2. Enqueue a pg-boss job `secrets:reencrypt` (worker is the same binary, per locked decision) that, in batches, reads every `secrets` row with the retiring key version, decrypts with the old DEK, re-seals under the new DEK, updates `ciphertext`/`nonce`/`key_version`.
3. When no rows reference the retiring version, mark it `retired` (+ `retiredAt`).
4. Audit-log the rotation start and completion (`audit` helper — never write rows directly, per conventions).
- Reads never block: a row is always decryptable by whichever version currently seals it.
- Writes during rotation go straight to the new active version (so the re-encrypt job's working set only shrinks).

### KEK rotation (break-glass, still needs redeploy) — see open question
- Generate a new KEK, re-wrap every `secret_keys.wrappedDek` under it (DEKs themselves don't change, so no `secrets` rows are touched), then `fly secrets set SECRETS_KEY=<new>` + redeploy. Rare; acceptable that it needs a restart.

## UI

- **Providers / Security** admin page (or a new "Security" section): a **Rotate encryption key** button, current active key version + rotation history (from `secret_keys`), and live progress of an in-flight re-encrypt job.
- Confirmation modal — rotation is heavy and audited; make it deliberate.

## Testing (per conventions — real Postgres in Docker, Vitest)
- Round-trip: seal under v1, rotate to v2, assert old rows decrypt during `retiring` and are re-encrypted to v2.
- Writes during rotation land on v2.
- A `secrets:reencrypt` job that crashes mid-batch is resumable (idempotent per row: re-run skips rows already at the active version).
- Wrong/old KEK fails closed (can't unwrap any DEK) rather than silently corrupting.

## Migration (one-time, from today's direct-key scheme)
The existing `secrets` rows are sealed **directly** under the old `SECRETS_KEY`, not under a DEK. On first boot after this ships:
1. Treat the current `SECRETS_KEY` value as the **v1 DEK** directly: insert a `secret_keys` row that represents "v1 = the legacy env key," wrapped under... itself? No — cleaner: keep the old env var as the **KEK**, generate a fresh v1 DEK, and run a one-shot re-encrypt that reads each row with the *legacy env key* and re-seals under the new v1 DEK. Gate this behind a boot migration flag so it runs exactly once.
2. After migration, the env key is only ever used as the KEK.
- **Must be forward-only and idempotent** (locked: migrations are forward-only). Decide: block boot until migration completes, or run lazily per-read with a fallback-to-legacy-key decrypt path (simpler ops, more code). Leaning toward a blocking boot migration since the secrets table is small (connector creds, not bulk data).

## Open questions (resolve before build)
1. **KEK rotation path** — build the re-wrap-all-DEKs path now, or leave KEK rotation as a documented manual runbook (redeploy) and ship only DEK rotation? (Asked Matt; deferred.)
2. **Retired key material** — keep `retired` wrapped DEKs for forensics, or hard-delete after re-encryption completes? (Keeping them means an old DB backup + current KEK can still decrypt old ciphertext from a backup — probably fine, but note it.)
3. **Migration strategy** — blocking boot migration vs. lazy per-read fallback for legacy rows.
4. **External KMS** — is env-KEK the long-term answer, or a stepping stone to AWS KMS / Fly's secrets-as-KMS? Env-KEK is strictly simpler and matches the single-tenant, self-hosted-per-client model; KMS adds a cloud dependency per install. Recommend env-KEK for now.

## Impact on the locked decision (apply only when approved to build)
`CLAUDE.md` Secrets row would change to:
> libsodium `crypto_secretbox` at rest in the DB. **Envelope encryption: a data key (DEK) in the DB encrypts all secrets; the DEK is wrapped under a key-encrypting key (KEK) from env (`SECRETS_KEY`). Operators rotate the DEK at runtime from the settings UI (no redeploy); KEK rotation is break-glass (redeploy).**
