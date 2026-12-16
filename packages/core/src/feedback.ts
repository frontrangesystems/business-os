import { eq } from 'drizzle-orm';
import { settings, type Db } from '@frontrangesystems/business-os-db';
import { sendFeedbackEmail, type FeedbackEmail, type SystemEmailDeps } from './system-email.js';

/**
 * Feedback notifications: who hears about a new feedback item.
 *
 * The address is runtime config, set by an admin on the Settings page and
 * stored in `settings` (scope `platform:feedback`, value `{ notifyEmail }`).
 * There is no default: with none saved, nothing is sent. Sending goes through
 * system email, so it also needs a Resend key.
 */

export const FEEDBACK_SETTINGS_SCOPE = 'platform:feedback';

interface WarnLogger {
  warn(obj: object, msg: string): void;
}

/** The saved notify address, or null. */
export async function getFeedbackNotifyEmail(db: Db): Promise<string | null> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.scope, FEEDBACK_SETTINGS_SCOPE))
    .limit(1);
  const to = (row?.value as { notifyEmail?: unknown } | undefined)?.notifyEmail;
  return typeof to === 'string' && to ? to : null;
}

/** Saves (string) or clears (null) the notify address. */
export async function saveFeedbackNotifyEmail(db: Db, notifyEmail: string | null, userId: string): Promise<void> {
  if (notifyEmail === null) {
    await db.delete(settings).where(eq(settings.scope, FEEDBACK_SETTINGS_SCOPE));
    return;
  }
  const value = { notifyEmail };
  await db
    .insert(settings)
    .values({ scope: FEEDBACK_SETTINGS_SCOPE, value, updatedBy: userId })
    .onConflictDoUpdate({ target: settings.scope, set: { value, updatedAt: new Date(), updatedBy: userId } });
}

/**
 * Emails the notify address about a new item, if one is saved. Never throws:
 * a failed send is logged at warn and swallowed, so it can never fail the
 * POST that created the item. Callers don't await it.
 */
export async function notifyNewFeedback(
  deps: SystemEmailDeps,
  item: FeedbackEmail,
  log?: WarnLogger,
): Promise<void> {
  try {
    const to = await getFeedbackNotifyEmail(deps.db);
    if (!to) return;
    await sendFeedbackEmail(deps, to, item);
  } catch (err) {
    log?.warn({ err }, 'feedback notify failed');
  }
}
