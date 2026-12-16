-- @business-os/db / 0006_app_log
-- Forward-only: never edit; write a follow-up.
--
-- Failures an admin needs to see on the Logs page: server 5xx responses and
-- errors reported by the browser (POST /api/client-log). Separate from
-- audit_log, which records state changes, not breakage. Agent failures are not
-- copied here; the Logs API reads them from agent_runs.
--
-- Never holds secrets: no request bodies, no query strings, no authorization or
-- cookie headers. `url` is the path only. Rows older than 30 days are pruned by
-- core (pruneAppLog) at boot and hourly.

CREATE TABLE app_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  source      text NOT NULL CHECK (source IN ('browser', 'server')),
  level       text NOT NULL CHECK (level IN ('error', 'warn')),
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  request_id  text,
  method      text,
  url         text,                      -- path only, query string stripped
  status      integer,
  message     text NOT NULL,             -- capped at 1000 chars by the writer
  detail      jsonb                      -- stack (capped 8000), user agent, page
);

-- The Logs page reads "newest first in a time window"; pruning deletes by age.
CREATE INDEX app_log_at_idx ON app_log (at DESC);
-- The user filter on the Logs page: one person's failures, newest first.
CREATE INDEX app_log_user_at_idx ON app_log (user_id, at DESC);
