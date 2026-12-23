## Overview

Build one FastAPI service that turns exchange records into a common **fill** and **cash event** format, then rebuilds trades from them. v1 covered Variational CSV import and has shipped; Variational, Hyperliquid and Kraken API sync plug in next as adapters. This plan implements the project's _User Requirements_ document and focuses on the backend. The initial build departs from it in two agreed ways, because cash events are not imported. It sets aside I-8's transfers upload, and net PnL need not reconcile with Variational's realized PnL and funding within $0.01. With no cost records, fees and funding are zero and net PnL is never marked provisional. It also keeps no raw exchange records, a departure from I-7.


| Decision            | Choice                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| Atomic trade record | Fills, with cash events added later for API exchanges; CSV import uses fills only                      |
| Trades              | Derived from fills and rebuildable; your journal fields are stored separately                              |
| Provenance          | Each fill records its connection, method and import run; no raw records or uploaded files are kept         |
| Credentials         | AES-256-GCM in Postgres, key held only in the backend environment, never returned by the API               |
| Browser to API      | Same origin through a Vercel rewrite, with an HttpOnly session cookie                                      |
| Background work     | Runs inside the single backend container; no queue or second service                                       |
| Database access     | Public TLS endpoint with verified TLS, a long random password and a least-privilege role; no IP rule for now |

## Architecture

![[Pasted image 20261128152734.png]]

| Piece            | Choice                                              | Notes                                                                                                                                                           |
| ---------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Front end        | Vercel Hobby, React, shadcn/ui, $0                  | Hobby is [limited to non-commercial personal use](https://vercel.com/docs/platform/fair-use-policy). Proxied requests time out, so syncs run in the background. |
| Backend and sync | DigitalOcean App Platform, one instance, Toronto region | [512 MiB at $5/month](https://docs.digitalocean.com/products/app-platform/details/pricing/index.html.md). Disk is not used for storage.                         |
| Database         | PlanetScale Postgres single node, AWS us-east-1, $5 | Automatic [backups every 12 hours, kept 2 days](https://planetscale.com/docs/postgres/backups.md) by default.                                                   |
| Images           | Cloudflare R2, $0                                   | [10 GB-month free](https://developers.cloudflare.com/r2/pricing/index.md).                                                                                      |

**Backend stack:** Python, FastAPI, uv, Pydantic v2, SQLAlchemy 2, psycopg 3, httpx, boto3 for R2. The app connects through PgBouncer on [port 6432](https://planetscale.com/docs/postgres/connecting.md) with server-side prepared statements off. Schema changes are numbered SQL scripts in `backend/migrations/`, run by hand on port 5432.

**Sync scheduling:** an in-process loop starts due syncs every 5 minutes, so it runs with no browser open (R-1). A unique database index allows one running sync per connection (I-4). A run with a stale heartbeat is marked failed after a restart.

### Repository layout

```text
backend/
  app/
    api/          routers, request and response schemas
    core/         settings, auth, crypto, logging
    db/           SQLAlchemy models, session
    exchanges/    base.py, variational/, hyperliquid/, kraken_spot/
    ingest/       normalize, upsert, sync runner, scheduler
    trades/       builder, calculations, estimates, matching, rebuild
    storage/      R2 client
  migrations/     numbered SQL scripts, run by hand
  tests/fixtures/
  Dockerfile
  pyproject.toml
frontend/
  openapi.json   API contract, exported by the backend
  src/client/    generated TypeScript client, not committed
.github/workflows/
.do/app.yaml
```

## Connections

A connection is one account on one exchange, and each exchange is a code adapter that returns the same normalized records (C-5). Adding an exchange adds an adapter and a registry entry, with no change to trade tables or screens.

|               | Variational                            | Hyperliquid              | Kraken Spot                              |
| ------------- | -------------------------------------- | ------------------------ | ---------------------------------------- |
| Current method | Trades CSV only                        | Connection only (built); fills later via API | Later, API                   |
| Secret fields | None for CSV. API: Ed25519 signing key | None                     | API secret                               |
| Other fields  | API key (public)                       | Wallet address           | API key (public)                         |
| Fill ID       | CSV `id`, API `trade_id`               | `tid`                    | `txid`                                   |
| Fee           | None in the CSV, so zero               | On each fill             | On each fill, in quote currency          |
| Funding       | Not imported, so zero                  | `userFunding`            | None (spot)                              |
| History limit | CSV: 365 days, 10,000 rows             | 10,000 most recent fills | Not documented; up to 100 fills per page |

### Adapter contract

```python
class ExchangeAdapter(Protocol):
    key: str                          # "variational"
    config_model: type[BaseModel]     # non-secret fields
    secret_model: type[BaseModel]     # SecretStr fields
    capabilities: Capabilities        # csv, api, funding, orders, positions

    csv_columns: tuple[str, ...]      # required headers
    def parse_row(self, row) -> ParsedRow: ...   # a fill or none, and a warning
    def test(self, config, secrets) -> TestResult: ...
    def fetch(self, config, secrets, cursors) -> Iterator[Page]: ...
```

CSV rows and API pages both become `NormalizedFill` objects (later also cash events, orders and positions), written by one shared function. `Page` is a batch plus the next cursor. Shared code does all database writes, so adapters stay pure and easy to test with saved fixtures.

### Exchange notes

- **Variational API.** The [API is in early access on testnet](https://docs.variational.io/api-documentation/overview.md), with mainnet listed as coming soon. [Requests are signed with Ed25519](https://docs.variational.io/api-documentation/authentication.md) and need a clock within 5 seconds. The [fills endpoint](https://docs.variational.io/api-specification/fills.md) needs only `read` scope.
- **Hyperliquid.** The [info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) needs no key, only the master or sub-account address (not an agent wallet). Because older fills drop off, connect it early and let sync keep history. Request unaggregated fills and de-duplicate across pages. [Funding](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals) has no ID, so build one from time, coin and hash.
- **Kraken Spot.** [Trade history](https://docs.kraken.com/api-reference/account-data/get-trades-history) returns fills with price, volume, fee and order ID, paged by cursor, up to 100 per page. There is no funding, so the adapter reports `funding: false`. Requests are [signed with HMAC-SHA512](https://docs.kraken.com/exchange/guides/rest/authentication.md) and an always-increasing nonce. A buy opens or adds to a position and a sell reduces it; a sell with no known holding flags the history for review. Import USD-quoted pairs only, since non-USD accounting is out of scope. Fees are listed in quote currency but [may be deducted in the base coin](https://support.kraken.com/in/articles/360001184886-How-to-interpret-Trades-history-fields), which can leave a small remainder. Before building, choose between reading ledger entries (an extra key permission) and a per-instrument dust tolerance.

## Trade data model

Store **fills** as the universal trade record, with **cash events** beside them. All three exchanges expose fills, the Variational export is already fill-level, and orders can't be rebuilt from it. Variational v1 uses no cash events.

| Layer             | Holds                                                       | Rule                                         |
| ----------------- | ----------------------------------------------------------- | -------------------------------------------- |
| Fill              | One execution: instrument, side, quantity, price, fee, time | One per exchange fill ID per connection      |
| Cash event        | Funding, realized PnL, fee                                  | Signed amount in its settlement asset        |
| Order (API phase) | Stops, targets and order links                              | Optional; trades never depend on it          |
| Trade             | One flat-to-flat position cycle                             | Derived; rebuilt when fills change           |
| Journal           | Your text, overrides and images                             | Never written by import or sync              |

### Variational trade export mapping

Your sample has 18 fills, all BTC `perpetual_future`, from Dec 2 to Dec 7, 2026 UTC. All are confirmed trades.

| CSV column                       | Stored as                   | Handling                                                       |
| -------------------------------- | --------------------------- | -------------------------------------------------------------- |
| `id`                             | `fills.external_id`         | De-duplication key                                             |
| `created_at`                     | `executed_at`               | Sample values are UTC (`Z`); reject values without a zone      |
| `side`                           | `side`                      | `buy` or `sell`                                                |
| `instrument_type` + `underlying` | `instruments.native_key`    | For example `perpetual_future:BTC`                             |
| `price`, `qty`                   | `price`, `quantity`         | Parsed as exact decimals, never floats                         |
| `trade_type`                     | `kind`                      | trade, liquidation, or settlement                              |
| `status`                         | filter                      | Only `confirmed` rows import; others show as skipped in the preview and are not stored |
| `liquidation_trigger_price`      | `liquidation_trigger_price` | Empty becomes NULL                                             |
| not present                      | `fee`, `external_order_id`  | Stored as NULL; an unknown fee adds nothing to a trade's fees  |

An earlier export included `perpetual_rwa_future`, although the [export documentation](https://docs.variational.io/technical-documentation/trade-and-transfer-history.md) says the type is always a perpetual future. So contract type is stored as open text, and an unknown value imports with a warning.

### Rebuild check on your sample

The flat-to-flat rule turns the 18 fills into 6 closed short trades with no open remainder and no flips. Gross PnL totals +$10.19304751, with 2 positive and 4 negative trades, and with no cost records net PnL is the same. Your real exports stay out of git, so CI uses synthetic rows with the same columns and formats (3 closed trades, net PnL 5.2914).

### Rules the importer and builder follow

- **Idempotency.** Upsert on connection and external ID. If a newer source changes a value, update the fill and rebuild that instrument. This assumes an exchange gives a fill the same ID in every export, which is not yet verified for Variational.
- **CSV to API (I-11).** The CSV `id` and API `trade_id` look like the same identifier, but this is unverified. Check on testnet. The fallback matches instrument, side, quantity, price and time within 2 seconds, and only when exactly one candidate exists.
- **Instrument names.** The API names markets by `symbol`. An alias table maps those to existing instruments.
- **Ordering.** Sort by execution time, then sequence, then external ID.
- **Flips.** `trade_fills` links fills to trades by quantity, on every exchange. When a fill exceeds the open position, the matching part closes that trade and the excess opens a new one in the opposite direction. Any fee is split by quantity, each trade's prices and PnL use only its share, and the shares always add up to the original fill.
- **Stable trade IDs.** A rebuild matches new trades to stored ones, one to one, by shared (fill, open or close role) pairs and then by shared fills, so a trade keeps its ID. A split fill belongs to two trades. A trade merged away has an *heir*, the new trade that took most of its fills.
- **Stable journals.** When trades merge, the images move to the heir, the text is appended to the heir's under a line naming the merged trade, and the overrides are written into the notes without being applied. The heir is flagged `merged_journals` until reviewed, and its journal `version` goes up. `trade_journal` has no cascade, so a missed case fails instead of deleting text.
- **Fees and funding.** `fees` (positive = paid) is the fee shares on a trade's fills plus its `fee` cash events. `funding` (negative = paid) is its `funding` events. Open trades show the totals so far. No records means zero. An adapter reports each fee on the fill or as an event, never both. `realized_pnl` events are not used, since gross PnL comes from fills.
- **Assigning cash events.** A fee or funding event goes to the trade open on that instrument at that time, both ends included; at a flip, to the closing trade. An event with no such trade, no instrument or an asset other than the settle asset is left unassigned.
- **Review flags.** `incomplete_history` when a liquidation or settlement fill opens or adds to a position. A CSV reports no position size, so other history that starts mid-position cannot be detected.
- **PnL.** For a closed trade, gross PnL is total sell value minus total buy value, and net PnL is gross + funding − fees. CSV import brings in no costs for Variational, so net PnL can differ from its balance by any real funding or fees; you can override net PnL on a trade.

### When trades are rebuilt

A rebuild runs **in the same transaction as the change that causes it**, so records and trades are never out of step. It replays each affected instrument from its first fill.

| Event | What is rebuilt |
|---|---|
| Import or sync adds or changes fills | The instruments touched |
| Sync writes fee or funding events (later) | Their instruments |
| `python -m app.cli rebuild-trades`, run by hand | Everything: after deploying a change to the builder or calculations |

CSV parse, an all-duplicate import, connection edits and journal edits rebuild nothing.

## Database schema

Fifteen tables cover CSV and API fills. Each phase adds the ones it needs as a script in `backend/migrations/` (`schema_migrations` records which have run). The DDL below loads cleanly in Postgres 16, and loading your sample twice leaves exactly 18 fills.

| Group       | Table                               | Purpose                                            |
| ----------- | ----------------------------------- | -------------------------------------------------- |
| Connections | `connections`                       | Exchange, nickname, non-secret config, soft delete |
| Connections | `connection_credentials`            | Encrypted secrets, one row per connection          |
| Reference   | `instruments`, `instrument_aliases` | Markets and their other names                      |
| Reference   | `instrument_market_data`            | Which price source product draws each instrument's chart, or why none does (migration 007) |
| Ingestion   | `sync_runs`                         | Sync and import log (I-6)                          |
| Ingestion   | `sync_cursors`                      | API resume points                                  |
| Records     | `fills`, `cash_events`              | Normalized exchange activity                       |
| Trades      | `trades`, `trade_fills`             | Derived position cycles and fill allocations       |
| Journal     | `trade_journal`, `images`           | Your text, overrides and screenshots               |
| Auth        | `sessions`, `login_attempts`        | Login state and rate limiting                      |

**Conventions:** money and quantities are `numeric(38,18)` (N-2), times are `timestamptz` in UTC (N-1), and ET is applied in queries. `orders` and `open_positions` tables arrive with API sync.

**Effective values:** one query (`app/trades/view.py`, not a database view) returns your journal override when present, else the computed value. The list, totals, details, calendar and export all read it. Stop loss and take profit resolve as manual, then exchange, then estimate (S-1), with a source label.

- Initial risk, R and expected RR use a stop only when it is on the loss side of entry. Expected RR also needs the take profit on the profit side.
- Net PnL, %, returns, R and outcome exist only for closed trades, and only closed trades accept overrides of them.
- Open price, close price and size cannot be overridden. Estimated stop and target follow the computed net PnL, not an override.

**Deletes:** removing a connection sets `deleted_at` and deletes its credential row. Erasing trades is an explicit, ordered delete in one transaction, journals first. Images are kept, detached from any trade, and nothing deletes their files.

```sql
CREATE TYPE side AS ENUM ('buy','sell');
CREATE TYPE fill_kind AS ENUM ('trade','liquidation','settlement');
CREATE TYPE ingest_method AS ENUM ('csv','auto','manual');

CREATE TABLE connections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exchange      text NOT NULL,   -- 'variational' | 'hyperliquid' | 'kraken_spot'
  nickname      text NOT NULL,
  config        jsonb NOT NULL DEFAULT '{}',  -- non-secret, e.g. wallet address
  sync_enabled  boolean NOT NULL DEFAULT false,
  last_success_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);
CREATE UNIQUE INDEX connections_nickname_live ON connections (lower(nickname))
  WHERE deleted_at IS NULL;

CREATE TABLE connection_credentials (
  connection_id uuid PRIMARY KEY REFERENCES connections ON DELETE CASCADE,
  ciphertext    bytea NOT NULL,  -- AES-256-GCM of the JSON secret fields, tag appended
  nonce         bytea NOT NULL CHECK (octet_length(nonce) = 12),
  key_version   smallint NOT NULL,
  hint          text,            -- last 4 chars of the public key only
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE instruments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exchange      text NOT NULL,
  native_key    text NOT NULL,   -- 'perpetual_future:BTC', 'BTC', 'XXBTZUSD'
  contract_type text NOT NULL,   -- open text: exchanges add new types
  base_asset    text NOT NULL,
  settle_asset  text NOT NULL DEFAULT 'USD',
  price_decimals smallint,
  UNIQUE (exchange, native_key)
);
CREATE TABLE instrument_aliases (
  exchange      text NOT NULL,
  alias         text NOT NULL,
  instrument_id uuid NOT NULL REFERENCES instruments,
  PRIMARY KEY (exchange, alias)
);

CREATE TABLE sync_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  method        ingest_method NOT NULL,
  status        text NOT NULL
                CHECK (status IN ('running','succeeded','failed')),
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

CREATE TABLE sync_cursors (
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  stream        text NOT NULL,   -- 'fills' | 'funding' | 'orders'
  cursor        jsonb NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id, stream)
);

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
  fees          numeric(38,18),
  funding       numeric(38,18),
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

CREATE TABLE trade_journal (
  trade_id      uuid PRIMARY KEY REFERENCES trades,  -- no cascade on purpose
  strategy      text,
  mistakes      text,
  went_well     text,
  notes_md      text,
  stop_loss     numeric(38,18),  -- numeric columns here are your overrides
  take_profit   numeric(38,18),
  net_pnl       numeric(38,18),
  pnl_pct       numeric(38,18),
  return_on_margin_pct numeric(38,18),
  return_on_equity_pct numeric(38,18),
  r_multiple    numeric(38,18),
  expected_rr   numeric(38,18),
  force_breakeven boolean NOT NULL DEFAULT false,
  merged        boolean NOT NULL DEFAULT false,  -- another journal was folded in
  version       integer NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cash_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  instrument_id uuid REFERENCES instruments,
  external_id   text NOT NULL,
  kind          text NOT NULL CHECK (kind IN
                ('funding','realized_pnl','fee')),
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
CREATE INDEX cash_events_assign
  ON cash_events (connection_id, instrument_id, occurred_at);
CREATE INDEX cash_events_trade ON cash_events (trade_id);

CREATE TABLE images (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_id      uuid REFERENCES trades ON DELETE SET NULL,
  object_key    text NOT NULL UNIQUE,
  content_type  text NOT NULL,
  byte_size     integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX images_trade ON images (trade_id);

CREATE TABLE sessions (
  token_hash    bytea PRIMARY KEY,  -- SHA-256 of the cookie token
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE TABLE login_attempts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip            inet,
  succeeded     boolean NOT NULL,
  attempted_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_recent ON login_attempts (attempted_at DESC);
```

### Market data (Binance and Coinbase)

`app/marketdata/` reads two public sources, neither of which needs a key. Candles and prices are fetched when asked, kept in memory for seconds to an hour, and never stored.

- **Binance USDⓈ-M futures** (`fapi.binance.com`), for crypto perpetuals. Only `PERPETUAL` contracts on coins are read, so no stocks, commodities, indexes or dated futures. Candles come up to 1,500 per request. Prices are in USDT and volume is in coins. The limit is 2,400 request weight a minute per IP; a 429 is not retried, since asking again earns a ban.
- **Coinbase Advanced Trade**, for spot, and for perps Binance does not list. It has spot and the US perpetuals (`BIP-20DEC30-CDE` is "BTC Perp"), up to 349 candles per request, and its perpetual volume is in contracts. Coinbase International perpetuals are not usable: read-only since Oct 2026, with no public candles.

Each instrument is matched once to a product, and the result is stored with its source in `instrument_market_data`, so ingest never touches it:

- A crypto perpetual wants Binance's perpetual, else Coinbase's perpetual, else Coinbase's USD spot market, labelled spot. A spot market wants Coinbase spot.
- A source that cannot be asked is an error ("unavailable"), never a reason to use the next one.
- Only crypto contract types match. `perpetual_rwa_future` and unknown types get no chart, since a real-world asset can share a ticker with an unrelated coin (`ANT`).
- Matching compares whole fields (`base`, `quote`, live), never product ID text. On Binance, USDT stands in for a dollar settle asset.
- The match is refused when the source's price is more than 3 times above or below the instrument's last fill price, which catches same-ticker collisions the names miss.
- Exchange names differ (`XBT` for `BTC`, Hyperliquid `kPEPE` is 1,000 PEPE, Binance `1000PEPE`), so aliases give a ticker and a price multiplier.
- A match found again when its product goes offline, or a day after finding none. A manual match from `python -m app.cli map-instrument` (`--provider binance|coinbase`) is never replaced.
- A match stored before Binance was added stays on Coinbase until `python -m app.cli rematch-instruments [--asset BTC]`.

## API endpoints

All routes sit under `/api/v1` and require a session cookie or script API key, except login and the health check. Decimals travel as strings, times as UTC ISO 8601, and calendar dates as ET days.

### Auth and system

| Method and path     | Purpose                                                 |
| ------------------- | ------------------------------------------------------- |
| `POST /auth/login`  | Check password, set session cookie                      |
| `POST /auth/logout` | Delete the session                                      |
| `GET /auth/session` | Report login state and expiry                           |
| `GET /status`       | App, database and image storage state; `degraded` when either is not `ok`, so read each check to say which. Requires login. Later adds last sync per connection, stale and failure flags (I-5) |
| `GET /healthz`      | Liveness for App Platform                               |

### Connections

| Method and path                               | Purpose                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /exchanges`                              | Supported exchanges, capabilities, and setting definitions with description and pattern; `can_test` says whether `POST /connections/test` can check it (C-1) |
| `GET /connections`                            | List with status; no secrets                                             |
| `POST /connections`                           | Create; credentials optional for CSV use                                 |
| `GET /connections/{id}`                       | One connection                                                           |
| `PATCH /connections/{id}`                     | Rename, change config, turn sync on or off                               |
| `DELETE /connections/{id}?erase_trades=false` | Remove credentials; keep or erase trades (C-4)                           |
| `POST /connections/test`                      | Test unsaved settings; stores nothing (C-3). Built for Hyperliquid: `{exchange, config}`; 422 on a refused address, 503 `exchange_unreachable` when it cannot be checked. Credential testing arrives with the first secret-taking adapter |
| `PUT /connections/{id}/credentials`           | Test, then replace the key; history stays                                |
| `DELETE /connections/{id}/credentials`        | Remove the key and stop sync                                             |

### Imports and sync

| Method and path                    | Purpose                                                             |
| ---------------------------------- | ------------------------------------------------------------------- |
| `POST /connections/{id}/csv/parse` | Upload one trades CSV; return each row with a status (I-8)          |
| `POST /connections/{id}/import`    | Import the selected fills, skipping ones already stored             |
| `POST /connections/{id}/sync`      | Stub until API sync. Later: returns 202, or 409 if running          |
| `GET /sync-runs`                   | Stub until API sync. Later: sync and import log                     |
| `GET /sync-runs/{id}`              | Stub until API sync. Later: counts and errors for one run           |

### Records and trades

| Method and path                        | Purpose                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /fills`                           | Filter by connection, instrument, `from`, `to`, `unmatched`; paged, newest first       |
| `GET /cash-events`                     | Also by kind, trade and `unassigned`; paged. Empty until something imports events      |
| `GET /instruments`                     | Markets seen so far                                                                    |
| `GET /trades`                          | `status`, `connection_id`, `instrument_id`, `direction`, `outcome`, `strategy`, `date_field`, `from_date`, `to_date`; `sort`, `order`, paged (L-3 to L-5). Rows carry `price_decimals`, `journal_version` and `force_breakeven` |
| `GET /trades/summary`                  | Count, net PnL, wins, losses, win rate, total R and trades missing R, for the same filters (L-6) |
| `GET /trades/{id}`                     | All fields, value sources, fills, cash events, images, journal                         |
| `PATCH /trades/{id}/journal`           | Autosave text and overrides; `null` resets to automatic (S-6)                          |
| `GET /strategies`                      | Earlier entries for suggestions; `search` returns up to 10 of the closest, typos allowed |
| `GET /calendar?months=2026-11`         | Daily and monthly totals in $ and R, missing-R counts (K-2 to K-5); up to 12 months, same non-date filters. Each day also says how it reads in $ and in R: `net_pnl_outcome`, `r_outcome` (win, loss or breakeven) |
| `GET /portfolio/pnl?range=30d`         | Cumulative net PnL of closed trades, one point per ET day for `7d`, `30d`, `6m`, `ytd`, `1y` or `5y` (P-1 to P-3). Returns the window's `from_date`, `to_date`, the `starting_pnl` before it, the `ending_pnl`, the `change_pnl` between them, and `points` of `date`, `net_pnl` (that day) and `cumulative_pnl`. Same non-date filters as the trade list |
| `GET /trades/{id}/candles?interval=5m` (Phase 5) | Public candles from the matched price source, fetched when asked and never stored. `from` and `to` are optional; the default is the trade with 30 candles either side, at most 1,500 candles. Intervals 1m, 5m, 15m, 1h, 4h, 1d. Says `supported: false` and why when no product matches (T-6) |
| `GET /trades/unrealized` (Phase 5) | Every open trade priced at the product's last trade: (price − average entry) × quantity still open, sign flipped for shorts. No fees, funding or partial closes. Blank with a `reason` when a trade can't be priced, and one failure never fails the others (L-8) |
| `GET /instruments/{id}/price` (Phase 5) | Last price, bid and ask from the same product, or blank when none matches |
| `POST /trades/{id}/images`             | Upload a pasted image: PNG, JPEG, GIF or WebP, 8 MB limit                              |
| `GET /images/{id}`                     | Check login, redirect to a short-lived R2 URL (A-7)                                    |
| `GET /export/trades.csv`               | CSV of trades and journal fields (R-3): the list's filters, `status` and sort, and `columns` in order; with none, everything, oldest first |

`from_date` and `to_date` are ET days, both included. Sorting puts blanks last in either direction; the default is newest closed first.

### Journal and images

- **Saving.** `PATCH` sends `version` (0 before the first save) and any fields. Left out keeps, `null` resets. A stale version is 409 `journal_conflict`.
- **Images in notes.** Notes are Markdown, and an image is `![screenshot](/api/v1/images/{id})`. The browser requests that address with the session cookie and is redirected to an R2 link that lasts 5 minutes. R2 addresses are never stored.
- **Settings.** `R2_ENDPOINT_URL` (no bucket in the path), `R2_IMAGES_BUCKET`, `R2_IMAGES_ACCESS_KEY_ID` (the token's ID, 32 characters) and `R2_IMAGES_SECRET_ACCESS_KEY` (SHA-256 of the token value). All four or none. Production reads them from the `production` GitHub environment's secrets.

### Key payloads

Create a connection. Secrets go in and never come back.

```json
POST /api/v1/connections
{
  "exchange": "kraken_spot",
  "nickname": "Kraken main",
  "config": {},
  "credentials": { "api_key": "...", "api_secret": "..." }
}

201 Created
{
  "id": "6f0c...",
  "exchange": "kraken_spot",
  "nickname": "Kraken main",
  "config": {},
  "has_credentials": true,
  "credential_hint": "x9Qa",
  "sync_enabled": false,
  "last_success_at": null
}
```

Parse a CSV. The request is multipart with one `file`, and nothing is written. `status` is `new`, `duplicate`, `changed`, `skipped` or `invalid`.

```json
200 OK
{
  "items": [
    { "line": 2, "status": "new", "message": null,
      "fill": { "external_id": "f39d...", "side": "buy", "kind": "trade",
        "instrument": { "native_key": "perpetual_future:BTC", "contract_type": "perpetual_future",
          "base_asset": "BTC", "settle_asset": "USD" },
        "quantity": "0.016", "price": "59321.93", "fee": null,
        "liquidation_trigger_price": null, "executed_at": "2026-11-27T14:55:10.764Z" } }
  ],
  "counts": { "new": 1, "duplicate": 0, "changed": 0, "skipped": 0, "invalid": 0 },
  "warnings": []
}
```

Import the selected rows by sending their `fill` objects back. They are validated again and de-duplicated.

```json
POST /api/v1/connections/{id}/import
{ "fills": [ { "external_id": "f39d...", "...": "the rest of the fill" } ] }

200 OK
{ "run_id": "b21e...", "added": 1, "updated": 0, "skipped": 0 }
```

Save journal edits. A stale `version` returns 409, so a second tab cannot silently overwrite text.

```json
PATCH /api/v1/trades/{id}/journal
{ "version": 3, "strategy": "Opening range", "stop_loss": "59500", "r_multiple": null }
```

Trade details. `fills` is sorted by time and feeds both the fill list and the chart markers (T-1, T-3). `quantity` is the part that belongs to this trade; `fill_quantity` is larger when a fill was split between two trades.

```json
GET /api/v1/trades/{id}
{
  "id": "9a1d...",
  "...": "other trade fields, value sources, journal",
  "fills": [
    { "id": "c07e...", "external_id": "f39ddb03-354d-4e59-b3b7-d22960f47385",
      "executed_at": "2026-11-27T14:55:10.764Z", "side": "buy", "role": "open",
      "price": "59321.93", "quantity": "0.016", "fill_quantity": "0.016",
      "fee": null, "kind": "trade" },
    { "id": "51bb...", "external_id": "0e2454cd-9345-49c6-bac4-09d29c717625",
      "executed_at": "2026-11-27T14:57:40.754Z", "side": "sell", "role": "close",
      "price": "59271.53", "quantity": "0.016", "fill_quantity": "0.016",
      "fee": null, "kind": "trade" }
  ]
}
```

Errors use one shape, `{ "error": { "code", "message", "fields" } }`, and never repeat submitted values.

### API contract

The backend's OpenAPI schema is the contract between front end and backend. FastAPI builds it from the routes and Pydantic models, and [Hey API](https://fastapi.tiangolo.com/advanced/generate-clients/) (`@hey-api/openapi-ts`) turns it into a typed TypeScript client. The front end calls the API only through that client, with no hand-written paths or request and response types.

- **Export.** `python -m app.cli export-openapi` writes `frontend/openapi.json` without needing a database or secrets. Commit the file, so contract changes show up in review and Vercel builds without Python.
- **Generate.** An npm script builds `frontend/src/client/` from that file before every dev run and build. Pin the generator to an exact version.
- **Connect.** The client calls relative `/api/v1` paths on the same origin, so the session cookie is sent and no backend host appears in front-end code. The Vercel rewrite handles production and a dev server proxy handles local work.
- **Schema quality.** Every route declares a response model, a tag and the shared error shape. A custom `generate_unique_id_function` keeps method names short and stable.
- **Compatibility.** Vercel and App Platform deploy separately, so make API changes additive and remove old fields in a later release.
- **Access.** Turn off the public `/docs` and `/openapi.json` routes in production.

## Credential security

Encrypt secrets in the backend with AES-256-GCM before they reach Postgres, and keep the key only in the backend's environment (A-6). A leaked database or backup then exposes no usable exchange key.

### What each exchange stores

| Exchange              | Encrypted            | Plain config                        | Rule                                                                     |
| --------------------- | -------------------- | ----------------------------------- | ------------------------------------------------------------------------ |
| Variational, CSV only | Nothing              | Nothing                             | No credential row                                                        |
| Variational, API      | Signing key, API key | Environment (testnet or production) | Create with `read` scope                                                 |
| Hyperliquid           | Nothing              | Wallet address (lowercase)          | Built. Never ask for a private key; 64-hex input is refused, never echoed or logged. Mainnet only. The address is checked with `userRole` before create, and one live connection per address (migration 008). Master and sub-accounts are separate connections |
| Kraken Spot           | API secret, API key  | Nothing                             | Grant only "Query closed orders & trades"; no trade or withdrawal rights |

### Encryption

- Use `AESGCM` from the Python `cryptography` library with a fresh 12-byte random nonce on every write.
- Encrypt the secret fields together as one JSON document.
- Bind each ciphertext to its row with associated data: `connection_id|exchange|key_version`. A ciphertext copied to another row fails to decrypt.
- Do not use `pgcrypto`, which would send the key to the database.

```python
def seal(secrets: dict, conn_id: str, exchange: str) -> Sealed:
    ver = settings.active_key_version
    nonce = os.urandom(12)
    aad = f"{conn_id}|{exchange}|{ver}".encode()
    data = json.dumps(secrets).encode()
    return Sealed(AESGCM(settings.keys[ver]).encrypt(nonce, data, aad), nonce, ver)
```

### Key handling

- `CREDENTIAL_KEYS` holds versioned 32-byte keys as an App Platform encrypted environment variable. `CREDENTIAL_ACTIVE_KEY` picks the one used for writes.
- Keep one offline copy in your password manager, separate from database backups. If it is lost, re-enter the exchange keys; trades are unaffected.
- To rotate: add a new version, switch the active one, run `python -m app.cli rotate-keys`, then remove the old version.
- GitHub Actions never receives this key. Tests generate a throwaway one.

### Never expose a saved secret (A-7)

- Response models have no secret fields. The API returns `has_credentials` and the last 4 characters of the public key.
- Request models use `SecretStr`. Replace FastAPI's default validation error, which echoes submitted input.
- Never log request bodies or auth headers, and redact known field names in logs and exception reports.
- Decrypt only inside a test or sync call; do not cache the plain text.
- Exchange hosts are fixed in code, so no setting can redirect a signed request elsewhere.

### App access

| Area                | Control                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| Password (A-1)      | Single user; Argon2id hash in `APP_PASSWORD_HASH`, set with a CLI command                                 |
| Session (A-2)       | Random 256-bit token; only its SHA-256 is stored; cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, 30 days |
| Cross-site requests | Check `Origin` on login and cookie-authenticated writes (API key requests skip it); no cross-origin access |
| Login limits (A-3)  | 5 failures per IP and 20 overall per 15 minutes; the overall cap covers spoofed IPs                       |
| Script key (A-4)    | Bearer token, hash in the environment, never sent to the front end                                        |
| Transport (A-5)     | HTTPS to Vercel and the backend; Postgres with `sslmode=verify-full`                                      |
| Database role       | The app role reads and writes rows only; schema scripts are run by hand with a role that can create tables |
| Images              | Private bucket; R2 token limited to that bucket; check file type by content, reject SVG; 8 MB limit       |
| Notes               | Sanitize rendered Markdown                                                                                |

**Limit of this design:** anyone who controls the running backend can decrypt the keys. Read-only exchange keys are what keep that from moving funds. Accepted for now: the database stays publicly addressable. To close that later, add the [dedicated egress IP](https://docs.digitalocean.com/products/app-platform/details/pricing/index.html.md) and an [IP restriction](https://planetscale.com/docs/postgres/connecting/ip-restrictions.md).

## Implementation plan

Build in nine phases, each deployable and each ending in a check you can run. Phases 0 to 5 are built and shipped as v1 (CSV based). Phase 6 (hardening) is still open; 7 and 8 add API sync. The Portfolio page was added after Phase 5 with `GET /portfolio/pnl`. Update the Status column when a phase changes.

| Phase              | Delivers                                                                       | Done when                                                            | Status |
| ------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------- | --- |
| 0. Foundations     | Repo, uv, Docker, CI, App Platform, PlanetScale, first SQL scripts, login      | A push to main deploys; login works through Vercel                   | Done |
| 1. Connections     | Exchange registry, connection CRUD                                             | Create, rename and delete work; submitted secrets are never echoed   | Done |
| 2. CSV import      | Variational CSV parser, row selection, import, import log, sync stubs          | A second import adds 0; a selected subset imports alone              | Done |
| 3. Trade engine    | Builder, flips, fees and funding, estimates, rebuild; fill, cash event and instrument reads | Your export gives 6 closed trades; net PnL totals +$10.19304751 | Done |
| 4. Trade API       | Journal table, list, summary, details, R and outcome, images, calendar, CSV export | Journal survives a rebuild; 5,000 trades load within 2 seconds (R-4) | Done |
| 5. Web app         | Connections, import, list, calendar, details, chart and its candles endpoint   | You can replace manual entry for a week of trades                    | Done |
| 6. Hardening       | Daily backups, restore drill, stale-data banner                                | A restore into a new database branch passes checks                   | Open, not started |
| 7. Variational API | Signing, fills, orders, positions, scheduler, CSV matching, cash event import  | No duplicates against CSV history                                    | Open, blocked on Variational API access |
| 8. More exchanges  | Hyperliquid, then Kraken Spot adapters                                         | No change to trade tables or screens (C-5)                           | Open. Hyperliquid connections can be created; fills, funding and Kraken are not built |

Phase 3's totals come from your 18-fill export, which is not committed.

Phase 7 depends on Variational opening its API for real accounts.

Credential support ships with the first adapter that takes a secret (Phase 7, or Kraken in Phase 8 if it comes first): encryption, `connection_credentials`, key rotation, the credential endpoints and `POST /connections/test`. It is done when secrets are absent from every response and log in tests. `DELETE /connections/{id}` gains `erase_trades` in Phase 2.

### Formatting and type checks

- **Ruff** formats and lints the backend. Use `ruff format` to rewrite files and `ruff check --fix` for safe lint fixes; CI runs both without changing files.
- **mypy** type-checks the backend in strict mode with the [Pydantic plugin](https://pydantic.dev/docs/validation/latest/integrations/dev-tools/mypy/), which checks model constructor arguments. SQLAlchemy models use `Mapped[...]` annotations, so they need no plugin.
- **Front end.** TypeScript's compiler checks types (`tsc`). Biome formats and lints.

Settings live in `backend/pyproject.toml`, with Ruff and mypy pinned in `uv.lock`:

```toml
[tool.ruff]
line-length = 100

[tool.ruff.lint]
select = ["E", "F", "I", "B", "UP", "S"]

[tool.ruff.lint.per-file-ignores]
"tests/**" = ["S101"]  # allow assert in tests

[tool.mypy]
strict = true
plugins = ["pydantic.mypy"]
files = ["app", "tests"]

[tool.pydantic-mypy]
init_forbid_extra = true
init_typed = true
warn_required_dynamic_aliases = true
```

### CI/CD

1. On every pull request, GitHub Actions runs `uv sync --locked`, `ruff format --check`, `ruff check`, `mypy`, pytest against a Postgres service, and a Docker build.
2. Pull requests also check the API contract: re-export the schema and fail if `frontend/openapi.json` differs, then generate the client and type-check the front end.
3. On main, after checks pass, the deploy job waits for approval in the `production` GitHub environment, then deploys the committed app spec to App Platform, filling in `DATABASE_URL` from that environment's secrets. Turn off automatic deploy on push so failing code cannot ship.
4. Schema changes are not part of a deploy. Run a new script from `backend/migrations/` by hand before approving the deploy that needs it, and keep it compatible with the running code.
5. The front end has its own workflow: on pull requests and main it runs a frozen install, `biome ci`, type checks, Vitest and a build. On main, after approval in the `production` environment, it deploys to Vercel with the CLI. Vercel's Git deploys are off.

### Backups (R-2)

PlanetScale's default 2-day retention is short. The backend scheduler runs a daily `pg_dump` with a read-only role, encrypts it to a public key whose private half you keep offline, and uploads it to a separate R2 bucket for 30 days. The same job copies new images there, and `GET /status` flags a missed backup. Test a restore in Phase 6 and after major schema changes.

### Tests that matter most

- Builder cases: scale in and out, flip, liquidation, settlement, history starting mid-position, equal timestamps, late-arriving fills.
- Idempotency: overlapping files, changed values, then CSV followed by API data.
- Journal safety: rebuilds that merge or split trades keep every note.
- Security: wrong key, swapped ciphertext, log capture, unauthenticated access to every route.
- Time: ET day grouping across the daylight saving changes.

### Risks

| Risk                                                  | Response                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Variational API stays testnet-only or changes         | CSV remains fully supported                                                                      |
| CSV and API IDs differ                                | Fallback matching, with ambiguous cases flagged                                                  |
| Export caps leave a gap in history                    | Accept overlapping files; flag forced closes that grow a position. Other gaps show as odd trades |
| Hyperliquid drops fills past 10,000                   | Connect early; import older history another way if needed                                        |
| Single 512 MiB instance or single-node database fails | Brief downtime is acceptable; restore from backups                                               |
| Chart library lacks drawing or risk-reward tools      | Run a short chart spike at the start of front end phase F5                                     |