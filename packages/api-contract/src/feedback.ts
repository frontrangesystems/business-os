import { z } from 'zod';

/**
 * Feedback contract: the limits and shapes the Feedback dialog, the admin
 * Feedback page and core's /api/feedback routes share. The table's CHECKs
 * (business-os-db 0007_feedback) hold the same limits.
 */

export const FEEDBACK_KINDS = ['problem', 'idea'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_STATUSES = ['new', 'planned', 'doing', 'done', 'wont'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

/** The longest message a person can send. */
export const FEEDBACK_MESSAGE_MAX = 4000;
/** The longest admin note. */
export const FEEDBACK_NOTE_MAX = 4000;
export const FEEDBACK_PAGE_MAX = 2000;

/**
 * An in-app path: starts with one "/", never "//" or "/\" (both open another
 * site), and has no backslash or whitespace (browsers turn "\" into "/" and
 * drop tabs and newlines, which can make "//" out of something that wasn't).
 */
const APP_PATH_RE = /^\/(?![/\\])[^\\\s]*$/;

/** True when `page` is safe to use as an in-app link. */
export function isAppPath(page: string): boolean {
  return page.length <= FEEDBACK_PAGE_MAX && APP_PATH_RE.test(page);
}

/** An in-app path: the query string and fragment are dropped first. */
export const FeedbackPage = z
  .string()
  .transform((p) => p.split(/[?#]/)[0] ?? '')
  .pipe(z.string().max(FEEDBACK_PAGE_MAX).regex(APP_PATH_RE, 'Must be a path in this app'));

export const SendFeedbackRequest = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  message: z.string().trim().min(1).max(FEEDBACK_MESSAGE_MAX),
  page: FeedbackPage.optional(),
  version: z.string().max(100).optional(),
});
export type SendFeedbackRequest = z.infer<typeof SendFeedbackRequest>;

export const UpdateFeedbackRequest = z
  .object({
    status: z.enum(FEEDBACK_STATUSES).optional(),
    adminNote: z.string().trim().max(FEEDBACK_NOTE_MAX).nullable().optional(),
  })
  .refine((b) => b.status !== undefined || b.adminNote !== undefined, { message: 'Nothing to change' });
export type UpdateFeedbackRequest = z.infer<typeof UpdateFeedbackRequest>;
