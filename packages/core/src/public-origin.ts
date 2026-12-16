import type { FastifyRequest } from 'fastify';

/**
 * This install's public origin (scheme + host, no trailing slash), for links
 * that leave the app: password resets, invites, feedback emails, OAuth
 * callbacks. One rule everywhere:
 *
 *   1. deps.publicUrl (set by the client shell),
 *   2. the PUBLIC_URL env var,
 *   3. the request itself: X-Forwarded-Proto (Fly's proxy sets it) and Host.
 *
 * Step 3 trusts the request's Host header, which a caller can set. Installs
 * should set a public URL so emailed links can't point somewhere else.
 */
export function publicOrigin(req: FastifyRequest): string {
  const configured = req.deps.publicUrl || process.env['PUBLIC_URL'];
  if (configured) return configured.replace(/\/+$/, '');
  const forwarded = req.headers['x-forwarded-proto'];
  const proto = (typeof forwarded === 'string' && forwarded.split(',')[0]?.trim()) || req.protocol || 'https';
  const host = req.headers.host || 'localhost';
  return `${proto}://${host}`;
}
