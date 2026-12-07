-- Instruments, fills and the log of what wrote them.
BEGIN;
-- First, so a second run fails here and changes nothing.
INSERT INTO schema_migrations (version, name) VALUES (4, 'fills');

CREATE TYPE side AS ENUM ('buy','sell');
CREATE TYPE fill_kind AS ENUM ('trade','liquidation','settlement');
CREATE TYPE ingest_method AS ENUM ('csv','auto','manual');

CREATE TABLE instruments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exchange       text NOT NULL,
  native_key     text NOT NULL,   -- 'perpetual_future:BTC', 'BTC', 'XXBTZUSD'
  contract_type  text NOT NULL,   -- open text: exchanges add new types
  base_asset     text NOT NULL,
  settle_asset   text NOT NULL DEFAULT 'USD',
  price_decimals smallint,
  UNIQUE (exchange, native_key)
);

CREATE TABLE sync_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  method        ingest_method NOT NULL,
  status        text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  started_at    timestamptz NOT NULL DEFAULT now(),
  heartbeat_at  timestamptz,
  finished_at   timestamptz,
  added         integer NOT NULL DEFAULT 0,
  updated       integer NOT NULL DEFAULT 0,
  skipped       integer NOT NULL DEFAULT 0,
  errors        jsonb NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX sync_runs_one_running ON sync_runs (connection_id)
  WHERE status = 'running';
CREATE INDEX sync_runs_recent ON sync_runs (connection_id, started_at DESC);

CREATE TABLE fills (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  instrument_id uuid NOT NULL REFERENCES instruments,
  external_id   text NOT NULL,
  external_order_id text,
  side          side NOT NULL,
  quantity      numeric(38,18) NOT NULL CHECK (quantity > 0),
  price         numeric(38,18) NOT NULL CHECK (price >= 0),
  fee           numeric(38,18),  -- positive = paid; NULL = unknown
  fee_asset     text,
  kind          fill_kind NOT NULL DEFAULT 'trade',
  liquidity     text CHECK (liquidity IN ('maker','taker')),
  executed_at   timestamptz NOT NULL,
  sequence      bigint,          -- tie-break within one timestamp
  reported_realized_pnl numeric(38,18),
  reported_position_before numeric(38,18),
  liquidation_trigger_price numeric(38,18),
  source        ingest_method NOT NULL,  -- source of the current values
  sync_run_id   uuid NOT NULL REFERENCES sync_runs,  -- the run that last wrote it
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, external_id)
);
CREATE INDEX fills_build_order
  ON fills (connection_id, instrument_id, executed_at, sequence, external_id);
COMMIT;
