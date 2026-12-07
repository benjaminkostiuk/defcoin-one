-- Exchange connections (C-1, C-2, C-4).
BEGIN;
-- First, so a second run fails here and changes nothing.
INSERT INTO schema_migrations (version, name) VALUES (3, 'connections');

CREATE TABLE connections (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exchange        text NOT NULL,
  nickname        text NOT NULL,
  config          jsonb NOT NULL DEFAULT '{}',  -- non-secret
  sync_enabled    boolean NOT NULL DEFAULT false,
  last_success_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE UNIQUE INDEX connections_nickname_live ON connections (lower(nickname))
  WHERE deleted_at IS NULL;
COMMIT;
