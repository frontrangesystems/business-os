import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '@frontrangesystems/business-os-db';
import { registerAuthRoutes } from './routes/auth.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerUserRoutes } from './routes/users.js';
import { registerLogRoutes } from './routes/logs.js';
import { registerFeedbackRoutes } from './routes/feedback.js';
import { stripQuery, capText, writeAppLog, TokenBucket, STACK_MAX } from './app-log.js';
import { registerUiServe } from './ui-serve.js';
import { registerFastifySentry } from './sentry.js';
import { registerModuleRoutes } from './modules.js';
import type { SecretsStore } from './secrets/index.js';
import { audit, type AuditContext } from './audit/index.js';
import type {
  AgentInventory,
  ManualTriggerer,
  ExternalOAuthBrokerLike,
} from './inventory.js';

export const SESSION_COOKIE = 'bos_sess';

export interface AppDeps {
  db: Db;
  secrets: SecretsStore;
  /** 32-byte symmetric key used to encrypt TOTP secrets at rest. */
  encryptionKey: Uint8Array;
  clientSlug: string;
  /** Brand name shown in TOTP enrollment. Defaults to "Business OS". */
  issuer?: string;
  /** Override the built-in cookie security default (true outside dev). */
  cookieSecure?: boolean;
  /** Fastify logger options. Tests pass `false` to silence. */
  logger?: boolean | { level?: string };
  /**
   * Serve @frontrangesystems/business-os-ui static assets at /. Default true outside tests.
   * Tests typically set this false to keep the app surface API-only.
   */
  serveUi?: boolean;
  /**
   * Inventory of what's registered (agents, connectors). The runtime's
   * Registry satisfies this. When omitted, admin endpoints that need it
   * return 503 — useful for tests of the auth-only surface.
   */
  inventory?: AgentInventory;
  /**
   * Manual run dispatcher. The runtime's Scheduler satisfies this. When
   * omitted, `POST /api/agents/:slug/run` returns 503.
   */
  trigger?: ManualTriggerer;
  /**
   * External OAuth brokers, keyed by provider name. The client shell
   * constructs the broker (e.g. ComposioSubstrate with the install's
   * COMPOSIO_API_KEY) and passes it here. Used by the /connect and
   * /finalize-connect routes. Omit to disable the broker-driven Connect
   * flow — Composio-backed connectors will return 503 on /connect.
   */
  externalOAuthBrokers?: {
    composio?: ExternalOAuthBrokerLike;
  };
  /**
   * Public URL of this install (e.g. https://os.cmconstruction.com or
   * http://localhost:4938 in dev). Used when constructing OAuth callback
   * URLs the broker redirects back to. Defaults to env PUBLIC_URL or the
   * Host header at request time.
   */
  publicUrl?: string;
  /**
   * Lazy broker resolver. When present, the connect/finalize-connect routes
   * call this instead of (or before) checking `externalOAuthBrokers`. The
   * resolver reads the provider's API key from the DB secrets store and
   * returns a fully-constructed broker, or null when the key is not yet
   * configured. Constructed by startServer when `externalOAuthBrokerFactories`
   * are provided; can also be set directly in tests / overrideAppDeps.
   */
  getExternalOAuthBroker?: (provider: string) => Promise<ExternalOAuthBrokerLike | null>;
  /**
   * Client-defined roles beyond the framework's 'admin'. Each entry surfaces
   * as a checkbox in the Users management UI and is accepted in role-assignment
   * API calls. Example: [{value:'estimator',label:'Estimator'}] for C&M.
   */
  customRoles?: Array<{ value: string; label: string }>;
}

declare module 'fastify' {
  interface FastifyRequest {
    requestId: string;
    deps: AppDeps;
    user?: { id: string; email: string; roles: string[] } | null;
    audit(action: string, meta?: Record<string, unknown>): Promise<void>;
    /** The error behind a failed response, stashed by onError for the app_log row. */
    appLogError?: Error;
  }
}

const SELECT_ONE = sql`SELECT 1`;

function defaultLoggerOpts(clientSlug: string): Record<string, unknown> {
  return {
    level: process.env.LOG_LEVEL ?? 'info',
    base: { client_slug: clientSlug },
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        '*.password',
        '*.totp',
        '*.token',
      ],
      censor: '[REDACTED]',
    },
    formatters: {
      level: (label: string) => ({ level: label }),
    },
  };
}

export function buildApp(deps: AppDeps): FastifyInstance & { deps: AppDeps } {
  const loggerOpt =
    deps.logger === false
      ? false
      : {
          ...defaultLoggerOpts(deps.clientSlug),
          ...(typeof deps.logger === 'object' ? deps.logger : {}),
        };

  const opts: FastifyServerOptions = {
    logger: loggerOpt as FastifyServerOptions['logger'],
    genReqId: (req) =>
      (req.headers['x-request-id'] as string | undefined) ?? randomUUID(),
    // Name the request-id field `request_id` everywhere (Fastify defaults to
    // `reqId`) so it matches the logging convention: every line carries
    // client_slug + request_id + user_id + agent_slug/module_slug.
    requestIdLogLabel: 'request_id',
    // Silence Fastify's built-in two-lines-per-request logging; we emit a single
    // structured access line in the onResponse hook below (with user_id +
    // response time, and level keyed off the status code).
    disableRequestLogging: true,
    trustProxy: true,
  };
  const app = Fastify(opts);

  app.addHook('onRequest', async (req) => {
    req.requestId = req.id as string;
    req.deps = deps;
    req.user = null;
    req.audit = async (action, meta) => {
      const ctx: AuditContext = {
        db: deps.db,
        requestId: req.requestId,
        userId: req.user?.id ?? null,
      };
      return audit(ctx, action, meta);
    };
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-request-id', req.requestId);
    return payload;
  });

  // Single structured access-log line per request. `req.log` already carries
  // client_slug + request_id (and user_id once requireUser has run); we add the
  // request shape, status, and elapsed time. Level tracks the status class so a
  // 5xx surfaces at error and a 4xx at warn. Health/readiness probes are skipped
  // — Fly hits them constantly and they'd drown the real traffic.
  // Server failures also go to app_log (the admin Logs page): onError stashes
  // the error, onResponse writes one row per 5xx. 4xx is the caller's problem
  // and is not stored. Fire and forget, capped per process so an error storm
  // can't flood the table.
  const serverLogCap = new TokenBucket(60);
  app.addHook('onError', async (req, _reply, error) => {
    req.appLogError = error;
  });

  app.addHook('onResponse', async (req, reply) => {
    // Path only: query strings can carry reset tokens and must not reach stdout.
    const path = stripQuery(req.url);
    if (path === '/healthz' || path === '/readyz') return;
    if (reply.statusCode >= 500 && serverLogCap.take()) {
      const err = req.appLogError;
      writeAppLog(
        deps.db,
        {
          source: 'server',
          level: 'error',
          userId: req.user?.id ?? null,
          requestId: req.requestId,
          method: req.method,
          url: path,
          status: reply.statusCode,
          message: err?.message || `${req.method} ${path} responded ${reply.statusCode}`,
          detail: err?.stack ? { stack: capText(err.stack, STACK_MAX) } : null,
        },
        req.log,
      );
    }
    const line = {
      method: req.method,
      url: path,
      statusCode: reply.statusCode,
      responseTimeMs: Math.round(reply.elapsedTime),
      user_id: req.user?.id ?? null,
    };
    if (reply.statusCode >= 500) req.log.error(line, 'request.completed');
    else if (reply.statusCode >= 400) req.log.warn(line, 'request.completed');
    else req.log.info(line, 'request.completed');
  });

  // Multipart/form-data support is a framework capability — any module route
  // can stream a file via `req.file()` / `req.parts()`. The plugin only engages
  // on a `multipart/form-data` content-type, so JSON routes are unaffected.
  // Limits are tuned for large bid PDFs (e.g. an 81 MB scanned plan set):
  // fileSize ~110 MB headroom above the module's ~100 MB cap; field counts kept
  // tiny since we only expect a single file part plus an optional filename.
  // We do NOT set `attachFieldsToBody` — routes consume the stream directly so
  // the file is never fully buffered in memory.
  void app.register(fastifyMultipart, {
    limits: {
      fileSize: 110 * 1024 * 1024,
      files: 1,
      fields: 4,
      fieldSize: 1024,
    },
  });

  app.get('/healthz', async () => ({ ok: true }));

  app.get('/readyz', async (req, reply) => {
    try {
      await req.deps.db.execute(SELECT_ONE);
      return { ok: true, db: 'up' };
    } catch (err) {
      req.log.error({ err }, 'readyz: db ping failed');
      reply.code(503);
      return { ok: false, db: 'down' };
    }
  });

  registerFastifySentry(app);
  registerAuthRoutes(app);
  registerAdminRoutes(app);
  registerUserRoutes(app, deps.customRoles);
  registerLogRoutes(app);
  registerFeedbackRoutes(app);

  // Modules go under /api/modules/<slug>. Registration is async (loads settings
  // from the DB) and must happen BEFORE Fastify's ready phase — startServer
  // awaits registerModuleRoutes(app, deps) after buildApp returns. Doing it
  // here in an onReady hook would fail with AVV_ERR_ROOT_PLG_BOOTED because
  // ready has already fired by then.

  if (deps.serveUi !== false) {
    registerUiServe(app);
  }

  // Expose deps on the app instance so callers (startServer) can re-use it
  // for late wiring like registerModuleRoutes(app, deps) before app.listen.
  (app as unknown as { deps: AppDeps }).deps = deps;
  return app as unknown as FastifyInstance & { deps: AppDeps };
}
