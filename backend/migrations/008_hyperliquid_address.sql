-- One live Hyperliquid connection per wallet address (C-1).
BEGIN;
INSERT INTO schema_migrations (version, name) VALUES (8, 'hyperliquid_address');

CREATE UNIQUE INDEX connections_hyperliquid_address_live ON connections (lower(config->>'address'))
  WHERE exchange = 'hyperliquid' AND deleted_at IS NULL;
COMMIT;
