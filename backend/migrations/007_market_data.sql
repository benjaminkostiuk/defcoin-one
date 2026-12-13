-- Which public price source product draws each instrument's chart.
BEGIN;
-- First, so a second run fails here and changes nothing.
INSERT INTO schema_migrations (version, name) VALUES (7, 'market_data');

-- Separate from instruments: importing fills never touches this, and a match can be
-- worked out again without disturbing the markets that trades point to.
CREATE TABLE instrument_market_data (
  instrument_id uuid PRIMARY KEY REFERENCES instruments ON DELETE CASCADE,
  provider      text NOT NULL,
  -- Blank when no product matches. `reason` then says why.
  product_id    text,
  market_type   text CHECK (market_type IN ('spot','perp')),
  -- Multiply the source's prices by this to get the instrument's: 1000 for a market that
  -- quotes 1000 units of the source's asset.
  price_multiplier numeric(38,18) NOT NULL DEFAULT 1 CHECK (price_multiplier > 0),
  -- A manual match is never replaced by an automatic one.
  match_source  text NOT NULL CHECK (match_source IN ('auto','manual','none')),
  reason        text,
  verified_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((match_source = 'none') = (product_id IS NULL)),
  CHECK ((product_id IS NULL) = (market_type IS NULL))
);
COMMIT;
