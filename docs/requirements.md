## Scope

v1 has shipped. It is a private, single-user trade journal that builds trades from exchange data and shows them as a list, a calendar and a portfolio curve.

**In scope (v1)**

- One user, one exchange: Variational (crypto and TradFi markets)
- Read-only data collection: CSV import first, then automatic and manual API sync
- Portfolio page: cumulative net PnL over time
- Trades page with list view, calendar view and trade details
- Journal fields, pasted images and a chart for each trade
- Connection management

**Not built after v1** (each item needs your confirmation before work starts)

- Placing, changing or cancelling orders
- Other exchanges, multiple users, password reset flows
- Hedged positions, options, spot holdings and non-USD accounting
- Analytics dashboards beyond the Portfolio page, alerts and tax reports
- Creating trades by hand, or merging and splitting them
- A mobile-specific layout (desktop browser first)

**Terms**

|   |   |
|---|---|
|Term|Meaning|
|Order|An instruction sent to an exchange, filled or not|
|Fill|An executed buy or sell with a price and quantity|
|Trade|All fills on one instrument, in one connection, from flat position back to flat|
|1R|The dollar amount at risk between entry and the initial stop loss|

**v1 exit criteria** (met, apart from the agreed departures in `CLAUDE.md`)

- Every imported fill belongs to exactly one trade, or is flagged as unmatched.
- Closed-trade net PnL reconciles with Variational's exported realized PnL and funding within $0.01.
- Re-running any import creates no duplicates and keeps everything you typed.

## Connections and data ingestion

The first release used CSV import, and API sync for real trades comes later, because Variational's [API overview](https://docs.variational.io/api-documentation/overview.md) lists only testnet as available. An [older docs page](https://docs.variational.io/technical-documentation/api) still says no user has trading API access.

### Connections

- **C-1** Create a connection by choosing an exchange and entering its credentials. Each exchange defines its own fields (key, secret, passphrase and so on). A connection used only for CSV upload needs none.
- **C-2** Give each connection a nickname. Rename and delete connections.
- **C-3** Test credentials before saving. Allow replacing a key without losing history.
- **C-4** Deleting asks for confirmation. It removes the credentials and keeps the trades, unless you choose to erase them.
- **C-5** Adding an exchange later must not change how trades, fields or screens work. Order features that aren't common across exchanges are dropped from trade data.

### Ingestion

- **I-1** Sync every 5 minutes, and on demand with a "Sync now" button. Applies once API sync is on.
- **I-2** The first sync pulls all available history. Later syncs pull only new or changed data.
- **I-3** Re-check unfinished orders every sync. The [order history](https://docs.variational.io/api-specification/orders.md) date filter uses placement time, so an old stop can fill later.
- **I-4** Never create duplicates. Run one sync per connection at a time.
- **I-5** Respect rate limits and retry failures. Show a banner when data is stale or a sync fails.
- **I-6** Keep a sync log in the backend: start time, trigger, records added or updated, and errors.
- **I-7** Tag every record with its source connection. Also store method (auto, manual, CSV), sync run, import time and the raw exchange record.

### Data kept

|   |   |
|---|---|
|Record|Fields common across exchanges|
|Order|Exchange ID, parent order ID, instrument, side, type, quantity, limit price, trigger price, fill price, status, reduce-only, created time|
|Fill|Exchange ID, order ID (may be empty), instrument, side, quantity, price, fee, time, kind (trade, liquidation, settlement)|
|Funding|Exchange ID, instrument, amount, time|
|Open position|Instrument, size, entry price, unrealized PnL, funding to date, leverage, as-of time|

### CSV import

- **I-8** Upload Variational's trades and transfers CSVs, preview the row counts, then import. Each import goes into a named connection, which needs no API key until sync is on.
- **I-9** Exports cover [up to a 365-day window and 10,000 rows](https://docs.variational.io/technical-documentation/trade-and-transfer-history.md) and omit pending items. Accept several overlapping files.
- **I-10** The documented trade columns include no order ID or order type, so CSV trades get only estimated or typed SL and TP.
- **I-11** When the API takes over, match records already imported from CSV instead of duplicating them.

### API limits to design around

- **Funding:** the API shows funding on [open positions](https://docs.variational.io/api-specification/account.md). I found no funding history endpoint, so closed-trade funding comes from CSV.
- **Fees:** the [fills reference](https://docs.variational.io/api-specification/fills.md) says Omni currently charges no trading fee. Keep the Fees field for later changes and other exchanges.

## Trade tracking

A trade is one position cycle: it opens when a flat position gets its first fill and closes when the position returns to zero. Positions are one-way, with no hedging: an opposite-side order always reduces the current position first.

### Building trades

1. Process fills in time order, separately for each connection and exact instrument.
2. The first fill sets direction: buy is Long, sell is Short.
3. Same-side fills add to the position. Opposite-side fills reduce it. The trade stays Open until size is zero.
4. A fill that flips the position is split: part closes the old trade, the rest opens a new one. Split its fee by quantity.
5. Liquidations and settlements close trades even without an order. Label how each trade closed.
6. A perpetual and a swap on the same asset (such as gold) are separate instruments.
7. If history starts mid-position, or rebuilt size disagrees with the exchange, flag the trade for review.
8. Late data recalculates affected trades. Typed fields, notes and images must survive. Assign each funding payment to the trade open on that instrument at that time.

### Calculations

|   |   |
|---|---|
|Value|Rule|
|Open / Close price|Quantity-weighted average of opening / closing fills|
|Size|Largest position held during the trade|
|Gross PnL|For a closed trade: total sell value − total buy value|
|Net PnL ($)|Gross PnL + funding (negative when paid) − fees|
|Gain/Loss (%)|Net PnL ÷ total value of opening fills|
|Return on margin and equity (%)|Net PnL ÷ margin used, and Net PnL ÷ account equity at open. Blank where data is missing.|
|Initial risk ($)|Distance from Open price to initial SL × Size|
|Gain/Loss (R)|Net PnL ÷ initial risk|
|Expected RR|Distance from Open price to TP ÷ distance from Open price to SL|

Until a trade's funding is imported, mark net PnL as provisional and use the last open-position funding figure, if any. Other missing inputs give a blank result, never zero. An SL on the wrong side of entry is not used as initial risk. Allow the user to make modifications to the values that override these calculations if necessary (e.g. setting the R value).

### Stop loss and take profit

- **S-1** Priority: your value (typed or set on the chart), then the exchange order, then an estimate from exit prices.
- **S-2** Use SL and TP orders whether or not they filled.
- **S-3** If a stop was moved, the first one is the initial SL used for R. Show later changes in the order list.
- **S-4** With several take profits, use their quantity-weighted average.
- **S-5** Link attached orders by parent order ID. Link standalone ones by instrument and the time the trade was open.
- **S-6** Show each value's source (Manual, Exchange, Estimated). A sync never overwrites Manual. Offer "reset to automatic".

### Estimated stop loss and take profit

When a closed trade has no typed value or exchange order, estimate from its exits and label the value **Estimated**.

|   |   |   |   |
|---|---|---|---|
|Result|Estimated value|Long|Short|
|Profit|TP = best exit price|Highest sell|Lowest buy|
|Loss|SL = worst exit price|Lowest sell|Highest buy|

Estimated values count in R totals. If R can't be computed, leave it blank until you enter R, SL or TP. Then recalculate the related values.

### Outcome and break-even

- **O-1** Outcome is set from net PnL: Win (green), Loss (red) or Break-even (yellow, within ±0.1R, or exactly $0 if R is blank).
- **O-2** You can override it to Break-even, or reset it. $, % and R colors follow Outcome.

## User interface

The side panel has Portfolio, Trades and Connections, plus sync status and log out. Portfolio is the page you land on. Trades has two modes: List and Calendar.

### Trade fields

|   |   |   |   |
|---|---|---|---|
|Field|Filled by|Editable|Notes|
|Date Open, Date Closed|System|No|ET|
|Asset|System|No|Includes contract type|
|Direction|System|No|Long green, Short red; always show the word|
|Status|System|No|Open or Closed|
|Connection|System|No|Nickname|
|Size, Duration|System|No||
|Open, Close price|System|No|Averages|
|Stop loss, Take profit|System or you|Yes|Table or chart|
|Gain/Loss ($), (%)|System|Yes|Net of fees and funding|
|Return on margin, on equity (%)|System|Yes|Blank where data is missing|
|Fees, Funding|System|No||
|Gain/Loss (R)|System|Yes|Override; blank if risk unknown|
|Expected RR|System|Yes|Override|
|Outcome|System|Yes|Drives result colors|
|Strategy|You|Yes|Suggests earlier entries|
|Mistakes|You|Yes|Free text|
|What went well|You|Yes|Replaces "Good stuff"|
|Notes|You|Yes|Text and pasted images|

### List view

- **L-1** Two tables: Ongoing trades and Past trades. One row per trade; clicking a row opens its details.
- **L-2** Sticky header. Horizontal scrolling with Asset pinned; long text is shortened in rows.
- **L-3** Sort by dates and numbers, ascending or descending. Sorting reorders all matching trades across every page; blanks go last. Default: newest closed first.
- **L-4** Past trades are paged (25, 50 or 100 rows).
- **L-5** Filter past trades by open or close date with a range picker. Also filter by asset, direction, outcome, strategy and connection.
- **L-6** Show totals for the filtered trades: count, net PnL, win rate and total R. Win rate excludes break-even trades.
- **L-7** Edit journal fields on the details page, or straight in a table cell. Changes save automatically and show "Saved". Notes are edited on the details page.
- **L-8** Ongoing rows show unrealized PnL with its as-of time, when the API supplies it.

### Trade details

- **T-1** Show all trade fields, the chart, and every order and fill for the trade. Cancelled and unfilled SL/TP orders can be toggled on.
- **T-2** The chart supports zoom, pan, timeframe changes and basic drawings (trend line, horizontal line, rectangle).
- **T-3** Mark every buy and sell at its time and price; hovering shows quantity. Open framed around the trade, in ET.
- **T-4** Show the RR tool when entry and SL or TP are known, including values derived from Expected RR. Dragging it updates SL, TP and RR.
- **T-5** The RR tool saves SL and TP, but other drawings are not saved (saved drawings are under Later versions).
- **T-6** Get candles from an outside public chart API, using a similar asset if the exact one is unavailable (best effort). Name the source on the chart. Without candles, the rest of the page still works.
- **T-7** Paste screenshots into Notes and read them inline later with formatting kept. Support headings, lists, bold and links; click an image to enlarge it.

Use an open-source chart library and accept fewer drawing tools. [Lightweight Charts](https://www.tradingview.com/lightweight-charts/) is a candidate; check its drawing and RR tool support during architecture.

### Calendar view

- **K-1** Pick a run of up to 12 consecutive months; show a full calendar for each, weeks starting on Sunday. All seven days are treated alike.
- **K-2** Each day sums trades **closed** that day (ET). Green is profit, red is loss, yellow is break-even and a day without closed trades is plain. A day is break-even when its total is exactly zero, or when every trade has R and the day's R is within ±0.1R. The color follows whichever of $ or R is shown.
- **K-3** Switch day values between $ and R. In R mode, flag days with trades missing R.
- **K-4** Click one day, then another, to see the combined value of that whole period, across months. Include trade count and wins/losses. The period's trades can be listed and opened.
- **K-5** Show each month's total, and a summary of a day's trades when hovering over it. The calendar takes the list's filters except its dates.
- **K-6** A partly closed trade counts only once, on its final close date.

### Portfolio view

- **P-1** A line chart of cumulative net PnL over time, one point per ET day, from closed trades only. Net PnL is net of fees and funding, as in the trade list. Open trades and unrealized PnL are not included.
- **P-2** Range buttons: 7D, 30D, 6M, YTD, 1Y and 5Y; default 30D. Each is a window of calendar days ending today (ET); YTD starts on January 1 (ET).
- **P-3** The line is the true running total: it starts at the net PnL of every trade closed before the window, not at zero. Days without closed trades carry the total forward.
- **P-4** Above the chart show the current total and the change over the range, with a word or sign, not color alone. Hovering a day shows its date, that day's PnL and the total.
- **P-5** Dollar values follow the Mask toggle.
- **P-6** Portfolio is the default page: opening the site, or logging in with nowhere to return to, lands here.

## Security, time and reliability

Only you can see or change data, and nothing you typed should be lost.

### Access and security

- **A-1** Every page and data request requires login with your password.
- **A-2** Stay logged in with a session token that expires (suggested: 30 days). Do not store the password in the browser.
- **A-3** Limit repeated login attempts and provide log out.
- **A-4** The backend accepts a login session, or an API key for scripts. The key is never shipped to the browser.
- **A-5** Traffic between browser, backend and database is secure.
- **A-6** Encrypt exchange credentials in the database with a secret key. Keep that key outside the database.
- **A-7** Never display or log saved secrets. Pasted images also require login.

### Time and numbers

- **N-1** Store times in UTC. Display, filter, pick dates and group days in America/New_York, labelled ET.
- **N-2** Calculate money and quantities with exact decimals. Show dollars to 2 places and prices at the instrument's precision.

### Reliability

- **R-1** Sync runs even when no browser is open.
- **R-2** Back up the database and images daily, with a tested way to restore.
- **R-3** Export past trades to CSV: those the list's filters match, with the columns shown, in their order. The API can still export all trades and journal fields.
- **R-4** With 5,000 trades, the list and calendar load within 2 seconds.

## Later versions

Still open from the first plan, with their requirements above: API sync (I-1 to I-5, R-1), daily backups and a restore drill (R-2), and the stale-data banner (I-5). See the phase tables in `docs/backend-plan.md` and `docs/frontend-plan.md`.

Ideas beyond that:

- More crypto and TradFi exchanges
- Performance analytics by strategy, asset and time of day
- Tags for mistakes and setups
- Saved chart drawings
- Manual trade entry, merge and split