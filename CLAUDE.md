# CLAUDE.md

## Overview

DefCoin One is a private, single-user trade journal. It imports exchange data, rebuilds trades from fills, and shows them as a list, a calendar and a detail page (chart and journal). The goal is to replace manual trade entry.

## Source docs

| File | Covers |
|---|---|
| `docs/requirements.md` | Behavior and requirement IDs (C-, I-, S-, O-, L-, T-, K-, P-, A-, N-, R-) |
| `docs/backend-plan.md` | Schema (DDL), API endpoints, security, phases |
| `docs/frontend-plan.md` | Pages, chart, autosave, library versions, open questions |

Read the relevant doc before building a feature. If docs conflict with each other or with this file, ask. Cite requirement IDs in commits and tests where useful.

## Scope

**Status:** v1 (CSV import, Trades, calendar, chart, journal, Portfolio) has shipped. Still open: backend Phase 6 (backups, restore drill, stale-data banner), Phase 7 (Variational API sync, blocked on Variational) and Phase 8 (more exchanges); frontend F7 (polish) is not done. Phase status tables are in `docs/backend-plan.md` and `docs/frontend-plan.md`; keep them current.

**Not built, and not yet approved after v1 (confirm before starting any):** order placement or changes, multiple users, password reset, hedged positions, options, spot holdings, non-USD accounting, strategy/asset analytics, alerts, tax reports, manual trade entry/merge/split, mobile layout.

**Agreed departures from requirements:** CSV import (all there is until API sync) brings in no cash events, so there is no transfers upload (I-8) and no $0.01 reconciliation with Variational. Fees and funding with no records count as zero, and net PnL is never marked provisional. Unrealized PnL is our own estimate from the public price source (price move on the quantity still open, no fees or funding), not a figure the exchange supplies (L-8). No raw exchange records or uploaded files are kept (the raw record part of I-7).

## Stack

| Layer | Technology |
|---|---|
| Backend | Python, FastAPI, Pydantic v2, SQLAlchemy 2, psycopg 3, httpx, boto3, `cryptography`, `argon2-cffi`, uv |
| Frontend | React 19, TypeScript 6.0, Vite, Tailwind v4, shadcn/ui on **Base UI**, Lucide, pnpm |
| Frontend libs | shadcn charts on Recharts (the Portfolio line chart); TanStack Router (routes in `router.tsx`), Query and Table v9; React DayPicker v10 (under shadcn's Calendar); `@web3icons/core` (coin logos, copied at build); dnd-kit (drag to reorder); CodeMirror 6 (notes, with our own Markdown live preview); React Hook Form + Zod (import `z` from `lib/zod`) + `@hookform/resolvers` |
| Frontend libs (proposed) | `decimal.js`; `date-fns` + `@date-fns/tz` |
| Chart | Lightweight Charts v5.4 (arrow markers by time, our own RR primitive); fallback KLineChart v10 |
| Candles and prices | Public endpoints, no key, proxied by the backend, never stored: Binance USDⓈ-M futures for crypto perps (Coinbase when Binance lacks the market), Coinbase Advanced Trade for spot |
| API client | `@hey-api/openapi-ts`, generated from OpenAPI |
| Tests | pytest; Vitest, Testing Library, MSW, Playwright |

Prefer current docs for Table v9, DayPicker v10 and Base UI; older examples are often wrong. Pin versions in lockfiles (generator pinned exactly). Ask before adding a dependency.

## Hosting

| Piece | Service |
|---|---|
| Frontend | Vercel Hobby (static SPA; `/api` rewrite to backend, then SPA fallback) |
| Backend + sync | DigitalOcean App Platform, one 512 MiB instance, Toronto |
| Database | PlanetScale Postgres, us-east-1. App: PgBouncer `:6432`, server-side prepared statements off. Schema scripts: run by hand, direct `:5432` |
| Images, backups | Cloudflare R2 (private, separate buckets) |
| CI/CD | GitHub Actions |

Both apps deploy from GitHub Actions after approval in the `production` environment; the hosts never deploy on push.

No queue, worker service or local disk storage. The sync scheduler runs inside the backend process.

## Layout

```text
backend/
  app/
    api/          routers, request/response schemas
    core/         settings, auth, crypto, logging
    db/           SQLAlchemy models, session
    exchanges/    base.py, variational/, hyperliquid/, kraken_spot/
    ingest/       normalize, upsert, sync runner, scheduler
    trades/       builder, calculations, estimates, matching, rebuild
    storage/      R2 client
    marketdata/   public price sources (Binance, Coinbase), product matching, in-memory cache
  migrations/     numbered SQL scripts, run by hand
  tests/fixtures/
  Dockerfile
  pyproject.toml
frontend/
  openapi.json    API contract (committed)
  vercel.json
  src/
    client/       generated (never edit or commit)
    routes/
    features/     auth, connections, trades, calendar, chart, journal, portfolio
    components/   ui/ (shadcn), shared
    lib/          time, money, query setup
    test/
  e2e/
docs/
.github/workflows/
.do/app.yaml
```

## Commands

Update this section as scaffolding lands.

```bash
# backend/
uv sync --locked
./start.sh                                    # local Postgres in Docker, rest from .env; docs at /docs
ENVIRONMENT=development uv run --env-file .env uvicorn app.main:app --reload   # uses .env's database
uv run ruff format && uv run ruff check --fix
uv run mypy
uv run pytest                                 # set TEST_DATABASE_URL for the Postgres test
uv run python -m app.cli hash-password        # also: generate-api-key
uv run python -m app.cli rebuild-trades       # needs DATABASE_URL; after changing trade math
uv run python -m app.cli map-instrument <instrument-id> <coinbase-product> [--multiplier N] [--force]
# database scripts: see backend/migrations/README.md
uv run python -m app.cli export-openapi       # after any API change; commit the file

# frontend/
pnpm install
pnpm generate                                 # src/client from openapi.json; the next 4 run it
pnpm dev                                      # :5173, proxies /api to :8000
pnpm format                                   # Biome format + safe fixes
pnpm lint
pnpm typecheck
pnpm test
pnpm build
# the e2e script is not set up yet
```

## Invariants (do not break)

**Data**
- Money and quantities: `Decimal` in Python, `numeric(38,18)` in Postgres, strings in JSON. Never floats. Frontend converts to number only to draw the chart.
- Store UTC (`timestamptz`); reject input without a zone. Display and group days in `America/New_York`, labelled ET. Never use the machine's time zone. Calendar days are `YYYY-MM-DD` strings; don't parse them with `new Date()`.
- Missing values are blank (`NULL`, shown as a dash), never zero. The only exception is a trade's fees and funding, which are zero when there are no records.
- Imports are idempotent: upsert on `(connection_id, external_id)`.
- Import and sync never write `trade_journal` or `images`, except that a rebuild which merges trades moves them to the surviving trade. Rebuilds keep trade IDs, notes and overrides.

**Trade engine**
- A trade is flat-to-flat, per connection and exact instrument. Positions are one-way.
- Order fills by execution time, sequence, external ID.
- A flipping fill is split by quantity (fee too); shares sum to the original.
- Rebuild trades in the same transaction as any write to fills or cash events. A trade keeps its ID across rebuilds.
- SL/TP priority: manual, exchange, estimate. Show the source.
- Read trade values (overrides applied) only from `app/trades/view.py`, so lists, totals, calendar and export agree.
- Open price, close price and size cannot be overridden.
- Calculation rules live in `docs/requirements.md`; don't improvise them. Trade math is server-side (except the RR drag preview).

**Architecture**
- Exchange adapters are pure (parse/fetch only); shared code does all DB writes. A new exchange must not change trade tables or screens.
- The frontend calls the API only through the generated client, on relative `/api/v1` paths. No hand-written API types.
- API changes are additive (frontend and backend deploy separately).
- Server data lives in TanStack Query, filters in the URL, the rest in component state. No global store. Display choices (table columns, date format, masking) and unsent journal edits are kept in `localStorage`.
- Server handles sort, filter, paging and totals.
- Chart library code stays in `features/chart/` behind our `TradeChart` interface. The Portfolio page's line chart is separate: shadcn's chart (Recharts) in `features/portfolio/`.
- All journal edits (drawer, table and chart) go through one save queue (`features/journal/saveQueue.ts`), with `version` checks (409 on stale).

**Security**
- Every route requires a session or script key, except login and health check. Add new routes to the protected router in `app/main.py`. Check `Origin` on login and on cookie-authenticated writes; API key requests skip it.
- Exchange secrets: AES-256-GCM, row-bound AAD, key only in backend env. Never return, log or echo them. Request models use `SecretStr`.
- Read-only exchange keys only. Exchange hosts are fixed in code.
- No secrets in the repo, in `VITE_` variables or in browser storage.
- Never turn note text into HTML; draw only this app's image addresses. Validate image type by content; reject SVG; 8 MB limit. Screenshots are never deleted.
- Disable `/docs` and `/openapi.json` in production.

## Code style

**Python**
- Ruff (line length 100; rules `E,F,I,B,UP,S`) and mypy strict with the Pydantic plugin.
- No logic in `__init__.py`: put classes and functions in named modules. Imports (re-exports) are fine there.
- SQLAlchemy models use `Mapped[...]`. Every route declares a response model, tag and the shared error shape `{ "error": { "code", "message", "fields" } }`.
- Schema changes only through a new numbered script in `backend/migrations/` (no Alembic). Never edit one that has run. Keep `app/db/models.py` in step.
- Do not write comments at the top of files to denote their purpose.

**TypeScript**
- Biome for format and lint, `tsc` for types.
- Format time only via `lib/time.ts`.
- Keep edits to `components/ui/` minimal.

**UI**
- Desktop first (1280px+). Every data view has loading, empty and error states.
- Light theme only for now. New pages go under the gated route in `router.tsx`.
- Color is never the only cue: add a word or sign. Use theme tokens for win, loss, break-even, long, short.
- Tabular, right-aligned numbers.

**Tests**
- Use `pytest.mark.parametrize` where possible to cut down on test code duplication. Prefer passing state in as params rather than having static "test" state in fixtures.

## Testing

Add tests with the feature. Priorities:
- Builder: scaling, flips, liquidation, settlement, mid-position history, equal timestamps, late fills.
- Idempotency and journal survival across rebuilds.
- Security: wrong key, swapped ciphertext, log capture, unauthenticated routes.
- ET grouping across DST; decimal precision end to end; save queue failures.
- **Golden fixture:** synthetic rows shaped like a Variational export; re-import adds 0. Real exports are never committed. It gives 3 closed trades with net PnL 5.2914.

## Working agreement

- Work one phase at a time.
- Ask questions if unsure. Confirm with me before implementing.
- Items marked proposed or listed under open questions need confirmation before you depend on them. Once confirmed, update the relevant doc.
- Don't build later-phase or out-of-scope features early.
- Run format, lint, type checks and tests before calling work done. Say what you couldn't verify.
- When a decision changes, update this file and the relevant doc.
- Don't re-invent the wheel: use the agreed libraries and patterns. If you want to change them, ask first.