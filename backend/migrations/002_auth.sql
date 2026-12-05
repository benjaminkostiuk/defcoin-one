-- Login sessions and login rate limiting (A-2, A-3).
BEGIN;
-- First, so a second run fails here and changes nothing.
INSERT INTO schema_migrations (version, name) VALUES (2, 'auth');

CREATE TABLE sessions (
  token_hash  bytea PRIMARY KEY,  -- SHA-256 of the cookie token
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE TABLE login_attempts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip            inet,
  succeeded     boolean NOT NULL,
  attempted_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_recent ON login_attempts (attempted_at DESC);
COMMIT;
