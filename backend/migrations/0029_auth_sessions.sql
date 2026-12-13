-- File: backend/migrations/0029_auth_sessions.sql
-- ASSET HUB (Phase 2 follow-up): sign-in history. Sign-in itself happens in Supabase Auth; the API sees
-- each sign-in as a new `session_id` in the access token (refreshed tokens keep the same session_id).
-- The first time the app loads the profile (GET /auth/me) with a new session, one row is stored here
-- and an AUTH.SIGN_IN audit entry (IP, user agent) is written in the same transaction, so the Audit Log
-- screen and the audit-logs report show every sign-in.
-- This table only makes the audit entry once-per-session (primary key); like audit_logs it is history:
-- rows are never updated or deleted.

-- Up Migration
CREATE TABLE auth_sessions (
  session_id    uuid PRIMARY KEY,               -- Supabase auth session id (JWT session_id)
  user_id       uuid NOT NULL REFERENCES users(id),
  auth_method   text,                           -- latest amr method: password, otp, oauth, ...
  signed_in_at  timestamptz NOT NULL,           -- amr timestamp, else first seen
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_auth_sessions_method CHECK (auth_method IS NULL OR auth_method ~ '^[a-z0-9_/-]{1,40}$'),
  CONSTRAINT chk_auth_sessions_time CHECK (signed_in_at <= first_seen_at + interval '5 minutes')
);
CREATE INDEX idx_auth_sessions_user ON auth_sessions(user_id, signed_in_at DESC);

CREATE FUNCTION fn_auth_sessions_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'auth_sessions is sign-in history and cannot be changed or deleted'
    USING ERRCODE = 'restrict_violation', HINT = 'HISTORY_IMMUTABLE';
END $$;
CREATE TRIGGER trg_auth_sessions_immutable BEFORE UPDATE OR DELETE ON auth_sessions
  FOR EACH ROW EXECUTE FUNCTION fn_auth_sessions_immutable();
CREATE TRIGGER trg_auth_sessions_no_truncate BEFORE TRUNCATE ON auth_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION fn_auth_sessions_immutable();

-- Down Migration
DROP TABLE auth_sessions;
DROP FUNCTION fn_auth_sessions_immutable();
