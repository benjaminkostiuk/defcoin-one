-- Records which scripts this database has run. Run once, before any other script.
BEGIN;
CREATE TABLE schema_migrations (
  version     integer PRIMARY KEY,
  name        text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO schema_migrations (version, name) VALUES (1, 'schema_migrations');
COMMIT;
