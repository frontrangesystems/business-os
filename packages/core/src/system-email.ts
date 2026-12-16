/**
 * System email — transactional emails sent by the framework itself (password
 * resets, new-user invites). Distinct from per-client email connectors that
 * agents use.
 *
 * The Resend key and the From address are runtime config: an admin sets them
 * on the Settings page (key encrypted in `secrets`, scope `platform:resend`;
 * From in `settings`, scope `platform:system-email`). They are read on every
 * send, so a new key takes effect in the app and the worker without a restart.
 * The env vars RESEND_API_KEY and FROM_EMAIL are a fallback for installs that
 * haven't saved one. With no key anywhere we log a warning and return early —
 * graceful degradation keeps the app bootable where email isn't configured.
 */

import { Resend } from 'resend';
import { eq } from 'drizzle-orm';
import { settings, type Db } from '@frontrangesystems/business-os-db';
import type { SecretsStore } from './secrets/index.js';
import { INVITE_TTL_MS, PASSWORD_RESET_TTL_MS } from './auth/password-reset.js';

export const RESEND_SECRET_SCOPE = 'platform:resend';
export const RESEND_SECRET_KEY = 'api_key';
export const SYSTEM_EMAIL_SETTINGS_SCOPE = 'platform:system-email';
export const DEFAULT_FROM_ADDRESS = 'noreply@updates.frontrangesystems.com';

export interface SystemEmailDeps {
  db: Db;
  secrets: SecretsStore;
}

export type ConfigSource = 'db' | 'env' | 'default';

export interface SystemEmailConfig {
  apiKey: string | null;
  keySource: Exclude<ConfigSource, 'default'> | null;
  fromAddress: string;
  fromSource: ConfigSource;
}

/** The saved From address, or null. */
export async function getSavedFromAddress(db: Db): Promise<string | null> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.scope, SYSTEM_EMAIL_SETTINGS_SCOPE))
    .limit(1);
  const from = (row?.value as { fromAddress?: unknown } | undefined)?.fromAddress;
  return typeof from === 'string' && from ? from : null;
}

/**
 * Where the key and From address come from: the DB first, then env, then the
 * framework default (From only). The send path and the Settings page both use
 * this, so what the page shows is what sends.
 */
export async function resolveSystemEmailConfig(
  deps: SystemEmailDeps,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SystemEmailConfig> {
  const dbKey = await deps.secrets.get(RESEND_SECRET_SCOPE, RESEND_SECRET_KEY);
  const envKey = env['RESEND_API_KEY'] || null;
  const dbFrom = await getSavedFromAddress(deps.db);
  const envFrom = env['FROM_EMAIL'] || null;
  return {
    apiKey: dbKey ?? envKey,
    keySource: dbKey ? 'db' : envKey ? 'env' : null,
    fromAddress: dbFrom ?? envFrom ?? DEFAULT_FROM_ADDRESS,
    fromSource: dbFrom ? 'db' : envFrom ? 'env' : 'default',
  };
}

/**
 * Saves (string) or clears (null) the key and the From address; an omitted
 * field is left alone. Clearing falls back to env, then the default.
 */
export async function saveSystemEmailConfig(
  deps: SystemEmailDeps,
  change: { apiKey?: string | null; fromAddress?: string | null },
  userId: string,
): Promise<void> {
  if (change.apiKey === null) await deps.secrets.delete(RESEND_SECRET_SCOPE, RESEND_SECRET_KEY);
  else if (change.apiKey !== undefined) await deps.secrets.put(RESEND_SECRET_SCOPE, RESEND_SECRET_KEY, change.apiKey);

  if (change.fromAddress === null) {
    await deps.db.delete(settings).where(eq(settings.scope, SYSTEM_EMAIL_SETTINGS_SCOPE));
  } else if (change.fromAddress !== undefined) {
    const value = { fromAddress: change.fromAddress };
    await deps.db
      .insert(settings)
      .values({ scope: SYSTEM_EMAIL_SETTINGS_SCOPE, value, updatedBy: userId })
      .onConflictDoUpdate({ target: settings.scope, set: { value, updatedAt: new Date(), updatedBy: userId } });
  }
}

interface SystemMessage {
  to: string;
  subject: string;
  html: string;
}

/**
 * Sends one system email. Returns false (with a warning) when no key is
 * configured. Throws on a Resend error, with the SDK error as `cause`.
 */
async function sendSystemEmail(deps: SystemEmailDeps, msg: SystemMessage): Promise<boolean> {
  const config = await resolveSystemEmailConfig(deps);
  if (!config.apiKey) {
    // eslint-disable-next-line no-console
    console.warn('[system-email] no Resend key configured — email NOT sent to', msg.to);
    return false;
  }

  const resend = new Resend(config.apiKey);
  const { error } = await resend.emails.send({ from: config.fromAddress, ...msg });

  if (error) {
    // Throw with the SDK error attached so the caller's req.log.error({ err }) captures
    // the full Resend error object in structured JSON. Don't interpolate error.message
    // into the thrown message — it can contain the recipient address.
    const wrapped = new Error('Failed to send system email');
    (wrapped as Error & { cause?: unknown }).cause = error;
    throw wrapped;
  }
  return true;
}

function describeTtl(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`;
}

function linkBlock(url: string, label: string, ttlMs: number): string {
  return `
      <p>
        <a href="${url}">${label}</a>
      </p>
      <p>This link expires in ${describeTtl(ttlMs)}.</p>
      <p style="font-size:12px;color:#666;">Or copy and paste this URL into your browser:<br>${url}</p>`;
}

/**
 * Sends a password-reset email to `to` containing the `resetUrl`.
 * Returns false (with a warning log) when no Resend key is configured.
 */
export async function sendPasswordResetEmail(
  deps: SystemEmailDeps,
  to: string,
  resetUrl: string,
): Promise<boolean> {
  return sendSystemEmail(deps, {
    to,
    subject: 'Reset your password',
    html: `
      <p>You requested a password reset.</p>${linkBlock(resetUrl, 'Click here to reset your password', PASSWORD_RESET_TTL_MS)}
      <p>If you didn't request this, you can safely ignore this email.</p>
    `,
  });
}

/**
 * Sends a new user their invite: a link to set their password (the same
 * /reset flow). If it lapses, "Forgot password" on the sign-in page sends a
 * fresh one. Returns false (with a warning log) when no Resend key is configured.
 */
export async function sendInviteEmail(
  deps: SystemEmailDeps,
  to: string,
  setPasswordUrl: string,
  appName: string,
): Promise<boolean> {
  return sendSystemEmail(deps, {
    to,
    subject: `You've been invited to ${appName}`,
    html: `
      <p>An account has been created for you on ${appName}. Set your password to sign in.</p>${linkBlock(setPasswordUrl, 'Set your password', INVITE_TTL_MS)}
      <p>If it has expired, use "Forgot password" on the sign-in page to get a new link.</p>
    `,
  });
}

/** Sends a test email to `to` (the signed-in admin). Returns false with no key. */
export async function sendTestEmail(deps: SystemEmailDeps, to: string): Promise<boolean> {
  return sendSystemEmail(deps, {
    to,
    subject: 'Test email',
    html: '<p>System email is working. Password resets and invites will send from this address.</p>',
  });
}

/** Escapes text for an HTML email body. Feedback is user-written, so it never goes in raw. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface FeedbackEmail {
  userLabel: string;
  kind: 'problem' | 'idea';
  page: string | null;
  message: string;
  /** Absolute link to the admin Feedback page. */
  feedbackUrl: string;
}

/**
 * Tells the operator about one new feedback item. Subject: "Feedback from
 * <user>: <first 60 chars>". Returns false (with a warning) with no Resend key.
 */
export async function sendFeedbackEmail(deps: SystemEmailDeps, to: string, item: FeedbackEmail): Promise<boolean> {
  const oneLine = item.message.replace(/\s+/g, ' ').trim();
  const head = oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine;
  const kind = item.kind === 'problem' ? "Something's wrong" : 'An idea';
  return sendSystemEmail(deps, {
    to,
    subject: `Feedback from ${item.userLabel}: ${head}`,
    html: `
      <p><strong>${escapeHtml(kind)}</strong> from ${escapeHtml(item.userLabel)}</p>
      <p>Page: ${item.page ? escapeHtml(item.page) : 'unknown'}</p>
      <p style="white-space:pre-wrap;">${escapeHtml(item.message)}</p>
      <p><a href="${escapeHtml(item.feedbackUrl)}">Open the Feedback page</a></p>
    `,
  });
}
