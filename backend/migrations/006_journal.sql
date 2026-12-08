-- What you write about a trade, and the screenshots attached to it.
BEGIN;
-- First, so a second run fails here and changes nothing.
INSERT INTO schema_migrations (version, name) VALUES (6, 'journal');

CREATE TABLE trade_journal (
  -- No cascade on purpose: removing a trade with a journal must fail, not lose text.
  trade_id      uuid PRIMARY KEY REFERENCES trades,
  strategy      text,
  mistakes      text,
  went_well     text,
  notes_md      text,
  -- Your overrides of calculated values. Blank means automatic.
  stop_loss     numeric(38,18),
  take_profit   numeric(38,18),
  net_pnl       numeric(38,18),
  pnl_pct       numeric(38,18),
  return_on_margin_pct numeric(38,18),
  return_on_equity_pct numeric(38,18),
  r_multiple    numeric(38,18),
  expected_rr   numeric(38,18),
  force_breakeven boolean NOT NULL DEFAULT false,
  -- Another trade's journal was folded into this one.
  merged        boolean NOT NULL DEFAULT false,
  version       integer NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE images (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Cleared when the trade is erased. The file stays in storage.
  trade_id      uuid REFERENCES trades ON DELETE SET NULL,
  object_key    text NOT NULL UNIQUE,
  content_type  text NOT NULL,
  byte_size     integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX images_trade ON images (trade_id);
COMMIT;
