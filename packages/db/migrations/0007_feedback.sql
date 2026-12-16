-- @business-os/db / 0007_feedback
-- Forward-only: never edit; write a follow-up.
--
-- Problems and ideas people send from inside the app (the Feedback item in the
-- sidebar), and the admin's triage of them on the Feedback page. Separate from
-- app_log (what broke, written by the app) and audit_log (state changes).
--
-- `user_label` keeps who sent it (name or email at the time) so an item still
-- reads right after the user is renamed or deleted. `page` is the path only,
-- query string stripped. `detail` holds the app version and user agent, never
-- secrets. Status changes are audit-logged without the message text.

CREATE TABLE feedback (
  id          bigserial PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  user_label  text NOT NULL,
  page        text,                      -- path only, query string stripped
  kind        text NOT NULL CHECK (kind IN ('problem', 'idea')),
  message     text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 4000),
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'planned', 'doing', 'done', 'wont')),
  admin_note  text,
  detail      jsonb,                     -- app version, user agent
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id) ON DELETE SET NULL
);

-- The Feedback page reads "newest first", usually filtered by status.
CREATE INDEX feedback_status_created_idx ON feedback (status, created_at DESC);
