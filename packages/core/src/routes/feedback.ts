import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import {
  feedback,
  users,
  FEEDBACK_KINDS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_STATUSES,
} from '@frontrangesystems/business-os-db';
import { requireUser, requireRole } from './_require-user.js';
import { TokenBucket, capText, stripQuery } from '../app-log.js';
import { getFeedbackNotifyEmail, notifyNewFeedback, saveFeedbackNotifyEmail } from '../feedback.js';

/**
 * Feedback API.
 *
 *   POST /api/feedback — any signed-in user sends a problem or an idea from the
 *     Feedback dialog. ~10 per hour per user. The page is stored as a path
 *     only. The operator is emailed in the background if a notify address is
 *     saved; the email can never fail or slow the request. 201 { id }.
 *
 *   GET /api/feedback — admin: newest first, filter by status and kind, max 500.
 *
 *   PATCH /api/feedback/:id — admin: change the status and/or the note.
 *     Audit-logged without the message or note text.
 *
 *   GET/PUT /api/platform/feedback — admin: the address new items are emailed
 *     to (Settings page). No default; null clears it.
 */

const FEEDBACK_BODY_LIMIT = 32 * 1024;
const FEEDBACK_MAX = 500;
const NOTE_MAX = 4000;
const DETAIL_STRING_MAX = 500;

const FeedbackBody = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  message: z.string().trim().min(1).max(FEEDBACK_MESSAGE_MAX),
  page: z.string().max(2000).optional(),
  version: z.string().max(100).optional(),
});

const FeedbackQuery = z.object({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  kind: z.enum(FEEDBACK_KINDS).optional(),
});

const FeedbackPatch = z
  .object({
    status: z.enum(FEEDBACK_STATUSES).optional(),
    adminNote: z.string().trim().max(NOTE_MAX).nullable().optional(),
  })
  .refine((b) => b.status !== undefined || b.adminNote !== undefined, { message: 'Nothing to change' });

const IdParam = z.object({ id: z.coerce.number().int().positive() });

/** This install's origin for links in emails. PUBLIC_URL wins; else the request's own. */
function origin(req: FastifyRequest): string {
  const publicUrl = process.env['PUBLIC_URL'];
  if (publicUrl) return publicUrl.replace(/\/+$/, '');
  const proto = (req.headers['x-forwarded-proto'] as string | undefined) ?? req.protocol ?? 'https';
  const host = req.headers['host'] ?? 'localhost';
  return `${proto}://${host}`;
}

const itemColumns = {
  id: feedback.id,
  createdAt: feedback.createdAt,
  userId: feedback.userId,
  userLabel: feedback.userLabel,
  userEmail: users.email,
  page: feedback.page,
  kind: feedback.kind,
  message: feedback.message,
  status: feedback.status,
  adminNote: feedback.adminNote,
  detail: feedback.detail,
  updatedAt: feedback.updatedAt,
};

export function registerFeedbackRoutes(app: FastifyInstance): void {
  // Per instance (so per process): ~10 per hour per user.
  const perUser = new TokenBucket(10, 3600_000);

  // ---------- POST /api/feedback ----------
  app.post(
    '/api/feedback',
    { preHandler: [requireUser], bodyLimit: FEEDBACK_BODY_LIMIT },
    async (req, reply) => {
      const body = FeedbackBody.safeParse(req.body);
      if (!body.success) {
        reply.code(400).send({ error: 'invalid_input', issues: body.error.issues });
        return;
      }
      const user = req.user!;
      if (!perUser.take(user.id)) {
        reply.code(429).send({ error: 'rate_limited', message: "You've sent a lot of feedback this hour. Try again later." });
        return;
      }

      const db = req.deps.db;
      const [me] = await db
        .select({ displayName: users.displayName, email: users.email })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);
      const userLabel = me?.displayName?.trim() || me?.email || user.email;
      const page = body.data.page ? capText(stripQuery(body.data.page), 500) : null;
      const detail: Record<string, string> = {};
      if (body.data.version) detail.version = body.data.version;
      const ua = req.headers['user-agent'];
      if (typeof ua === 'string') detail.userAgent = capText(ua, DETAIL_STRING_MAX);

      const [row] = await db
        .insert(feedback)
        .values({
          userId: user.id,
          userLabel,
          page,
          kind: body.data.kind,
          message: body.data.message,
          detail,
        })
        .returning({ id: feedback.id });
      await req.audit('feedback.create', { feedbackId: row!.id, kind: body.data.kind });

      // Background: never awaited, never throws.
      void notifyNewFeedback(
        req.deps,
        {
          userLabel,
          kind: body.data.kind,
          page,
          message: body.data.message,
          feedbackUrl: `${origin(req)}/feedback`,
        },
        req.log,
      );

      reply.code(201).send({ id: row!.id });
    },
  );

  // ---------- GET /api/feedback ----------
  app.get('/api/feedback', { preHandler: [requireUser, requireRole('admin')] }, async (req, reply) => {
    const q = FeedbackQuery.safeParse(req.query);
    if (!q.success) {
      reply.code(400).send({ error: 'invalid_input' });
      return;
    }
    const filters: SQL[] = [];
    if (q.data.status) filters.push(eq(feedback.status, q.data.status));
    if (q.data.kind) filters.push(eq(feedback.kind, q.data.kind));
    const items = await req.deps.db
      .select(itemColumns)
      .from(feedback)
      .leftJoin(users, eq(feedback.userId, users.id))
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(feedback.createdAt), desc(feedback.id))
      .limit(FEEDBACK_MAX);
    return { items };
  });

  // ---------- PATCH /api/feedback/:id ----------
  app.patch('/api/feedback/:id', { preHandler: [requireUser, requireRole('admin')] }, async (req, reply) => {
    const params = IdParam.safeParse(req.params);
    const body = FeedbackPatch.safeParse(req.body);
    if (!params.success || !body.success) {
      reply.code(400).send({ error: 'invalid_input' });
      return;
    }
    const { id } = params.data;
    const { status, adminNote } = body.data;
    const db = req.deps.db;
    const [before] = await db.select({ status: feedback.status }).from(feedback).where(eq(feedback.id, id)).limit(1);
    if (!before) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db
      .update(feedback)
      .set({
        ...(status !== undefined ? { status } : {}),
        ...(adminNote !== undefined ? { adminNote: adminNote || null } : {}),
        updatedAt: new Date(),
        updatedBy: req.user!.id,
      })
      .where(eq(feedback.id, id));
    await req.audit('feedback.update', {
      feedbackId: id,
      ...(status !== undefined ? { from: before.status, to: status } : {}),
      ...(adminNote !== undefined ? { noteChanged: true } : {}),
    });
    const [item] = await db
      .select(itemColumns)
      .from(feedback)
      .leftJoin(users, eq(feedback.userId, users.id))
      .where(eq(feedback.id, id))
      .limit(1);
    return { item };
  });

  // ---------- GET /api/platform/feedback ----------
  app.get('/api/platform/feedback', { preHandler: [requireUser, requireRole('admin')] }, async (req) => {
    return { notifyEmail: await getFeedbackNotifyEmail(req.deps.db) };
  });

  // ---------- PUT /api/platform/feedback ----------
  app.put('/api/platform/feedback', { preHandler: [requireUser, requireRole('admin')] }, async (req, reply) => {
    const body = z.object({ notifyEmail: z.string().trim().email().nullable() }).safeParse(req.body);
    if (!body.success) {
      reply.code(400).send({ error: 'invalid_input', hint: 'notifyEmail must be an email address, or null to stop the emails' });
      return;
    }
    await saveFeedbackNotifyEmail(req.deps.db, body.data.notifyEmail, req.user!.id);
    await req.audit(body.data.notifyEmail === null ? 'admin.platform.feedback.notify.clear' : 'admin.platform.feedback.notify.update', {});
    return { ok: true as const };
  });
}
