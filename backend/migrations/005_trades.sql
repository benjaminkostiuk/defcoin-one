-- Trades derived from fills, the fills each one uses, and cash events.
BEGIN;
-- First, so a second run fails here and changes nothing.
INSERT INTO schema_migrations (version, name) VALUES (5, 'trades');

CREATE TABLE trades (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  instrument_id uuid NOT NULL REFERENCES instruments,
  direction     text NOT NULL CHECK (direction IN ('long','short')),
  status        text NOT NULL CHECK (status IN ('open','closed')),
  close_reason  fill_kind,
  opened_at     timestamptz NOT NULL,
  closed_at     timestamptz,
  max_size      numeric(38,18) NOT NULL,
  open_price    numeric(38,18) NOT NULL,
  close_price   numeric(38,18),
  open_value    numeric(38,18) NOT NULL,
  gross_pnl     numeric(38,18),
  fees          numeric(38,18),  -- positive = paid
  funding       numeric(38,18),  -- negative = paid
  net_pnl       numeric(38,18),
  exchange_stop_loss    numeric(38,18),
  exchange_take_profit  numeric(38,18),
  estimated_stop_loss   numeric(38,18),
  estimated_take_profit numeric(38,18),
  margin_used    numeric(38,18),
  equity_at_open numeric(38,18),
  review_flags   text[] NOT NULL DEFAULT '{}',
  recalculated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trades_closed ON trades (closed_at DESC) WHERE status = 'closed';
CREATE INDEX trades_series ON trades (connection_id, instrument_id, opened_at);
CREATE UNIQUE INDEX trades_one_open ON trades (connection_id, instrument_id)
  WHERE status = 'open';

CREATE TABLE trade_fills (
  trade_id      uuid NOT NULL REFERENCES trades ON DELETE CASCADE,
  fill_id       uuid NOT NULL REFERENCES fills ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('open','close')),
  quantity      numeric(38,18) NOT NULL CHECK (quantity > 0),
  fee           numeric(38,18),
  PRIMARY KEY (trade_id, fill_id)
);
CREATE INDEX trade_fills_fill ON trade_fills (fill_id);

CREATE TABLE cash_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  instrument_id uuid REFERENCES instruments,
  external_id   text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('funding','realized_pnl','fee')),
  amount        numeric(38,18) NOT NULL,  -- signed: negative = paid out
  asset         text NOT NULL,
  funding_rate  numeric(38,18),
  occurred_at   timestamptz NOT NULL,
  trade_id      uuid REFERENCES trades ON DELETE SET NULL,
  source        ingest_method NOT NULL,
  sync_run_id   uuid NOT NULL REFERENCES sync_runs,  -- the run that last wrote it
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, kind, external_id)
);
CREATE INDEX cash_events_assign ON cash_events (connection_id, instrument_id, occurred_at);
CREATE INDEX cash_events_trade ON cash_events (trade_id);

-- The setting is gone: a connection with no cost records has no costs.
UPDATE connections SET config = config - 'assume_zero_costs' WHERE exchange = 'variational';
COMMIT;
