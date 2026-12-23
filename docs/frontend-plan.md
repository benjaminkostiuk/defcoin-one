## Overview

Note: Not everything in this plan is finalized, some things are proposed. If you have a better idea, ask before coding. Once finalized in code, update this plan.

Build a client-only React app that reads and edits data through the FastAPI backend. The server stays the source of truth for trades and calculations; the browser displays them, saves journal edits and draws the chart. This plan implements the project's _User Requirements_ document and builds on the _Backend - Architecture & Implementation Plan_. Library versions and facts were checked on Nov 28, 2026.

| Decision        | Choice                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------- |
| App type        | Single-page app built with Vite, deployed as static files on Vercel                      |
| Components      | shadcn/ui on Tailwind CSS v4                                                             |
| Chart           | Lightweight Charts v5.4 (decided in F5); KLineChart v10 as fallback                      |
| Candle data     | Binance USDⓈ-M futures for crypto perps, Coinbase for spot, fetched through the backend  |
| Portfolio chart | shadcn's line chart, which is built on Recharts (added for the Portfolio page) |
| Calendar        | No new library: React DayPicker (already under shadcn's Calendar) with a custom day cell |
| Server data     | TanStack Query over the generated Hey API client                                         |
| Tables          | TanStack Table v9 with server-side sort, filter and paging                               |
| Routing         | TanStack Router, routes in code (`router.tsx`), filters kept in the URL |
| Notes editor    | CodeMirror 6 with our own Obsidian-style live preview, saving the Markdown as typed      |
| Format and lint | Biome; `tsc` for types                                                                   |

SPA is proposed over Next.js because every page sits behind a login, there is nothing to pre-render, and the backend already owns the server side.

## Chart

Neither candidate ships a risk-reward tool, so we build that either way. The difference is how much of the interaction the library handles for us.

|Need|KLineChart 10.1|Lightweight Charts 5.3|
|---|---|---|
|License|Apache-2.0|Apache-2.0, [TradingView attribution required](https://www.npmjs.com/package/lightweight-charts)|
|Fills at time and price|Custom overlay; points are time and value|Built-in [price-positioned markers](https://tradingview.github.io/lightweight-charts/docs/release-notes), or a custom primitive|
|Trend and horizontal lines|[Built in](https://klinecharts.com/en-US/guide/overlay)|Not built in; plugin or own code|
|Rectangle|Custom overlay|Plugin or own code|
|Draggable RR tool|Custom overlay with [drag start, move and end events](https://klinecharts.com/en-US/guide/overlay)|Custom primitive plus our own drag handling, or a third-party plugin|
|ET time axis|[`setTimezone`](https://klinecharts.com/en-US/api/instance/setTimezone)|[No time zone support](https://tradingview.github.io/lightweight-charts/docs/time-zones); we convert or format times|
|Timeframes|Data loader keyed by period|We swap the series data|
|Size, minified and gzipped|About 61 KB|About 61 KB|
|Main risk|Smaller community (4.3k GitHub stars); v10 is a major upgrade from July 2026|More code to write and maintain|

**Decided in F5: Lightweight Charts.** Arrow markers placed by candle time are built in (`createSeriesMarkers`, no price needed), and the RR tool fits its documented series-primitive and hit-test path. KLineChart has no arrow overlay among its built-ins, and its docs don't say that an overlay point can be given by time alone. What we write ourselves: the RR primitive (`features/chart/rrTool.ts`) and the ET axis formatters. The library has no time zone support, so times stay UTC and `localization.timeFormatter` and `timeScale.tickMarkFormatter` format them in ET (shifting timestamps would repeat an hour at the fall DST change). Its TradingView attribution logo stays on. KLineChart remains the fallback if the browser checks below fail.

**Other options**

- [`lightweight-charts-drawing`](https://github.com/deepentropy/lightweight-charts-drawing) (MIT) adds 86 tools to Lightweight Charts, including long and short position. It was first published in Feb 2026, is still 0.x with breaking changes, and the npm package lists one maintainer. Its position tool stores entry as a draggable point, while our entry must stay fixed to the open price. If the fallback is used, pin the version and review it, since it runs inside your logged-in session.
- TradingView Advanced Charts is ruled out: TradingView [does not provide it for personal use](https://in.tradingview.com/free-charting-libraries/).

### Browser checks (F5)

The code and its unit tests are written, but canvas drawing and dragging can't run in the test environment. Check these by hand against real candles, and fall back to KLineChart if the library can't do them. **Not yet checked in a browser.**

1. Markers sit at the exact fill price on the right candle on every timeframe, including several fills in one candle.
2. Hover shows quantity, price and ET time.
3. The RR tool drags stop and target, keeps entry fixed, and reports the final prices once on release.
4. Trend line, horizontal line and rectangle can be drawn, moved and deleted.
5. The ET axis is correct across a daylight saving change, and 4h and 1D candles show the right dates.
6. The view opens framed around the trade, and the price axis includes SL, TP and all fills.
7. Panning toward either end loads the next set of candles there, older or newer.
8. Switching timeframe keeps drawings and overlays in place.
9. Light and dark themes can be applied.

### Wrapper design

All chart code lives in `features/chart/` behind our own interface, so a library change stays in one folder.

```tsx
<TradeChart
  candles={candles}            // numbers, for drawing only
  interval={interval}
  fills={trade.fills}
  levels={levels}              // resolved RR tool, or null (see below)
  ratioIsManual={...}          // your own Expected RR, which a drag may contradict
  onCommit={(changes) => queue.edit(target, changes)}  // decimal strings
  canLoadOlder={...}
  onNeedOlder={loadOlder}
/>
```

- Create the chart once in a ref and update it through effects. Dispose it on unmount; test under React Strict Mode.
- Dragging stays inside the chart (the mouse press is taken before the chart sees it, so it doesn't pan). React state and the API are updated only on release; Escape cancels.
- Load the chart code only with the trade drawer or later.

### Fills on the chart (T-3)

- Draw buys and sells with different shape, position and color, so color is not the only cue.
- A fill's horizontal position is its candle; its vertical position is the exact price.
- The crosshair's horizontal line follows the pointer. Holding Ctrl holds it to the candle's nearest open, high, low or close.
- Measure: Shift-click starts, the next click ends, and it stays until another click on the chart (dragging to pan keeps it). It shows the price change and the percent change from the start price, not leveraged or sized. Ctrl snaps its points too, Escape cancels one being made, and changing the timeframe clears it. Nothing is saved.
- When fills overlap, show one marker with a count; hover lists each fill.
- Hovering a row in the fills table highlights its marker, and the reverse.
- Use `quantity` (this trade's share) and note `fill_quantity` when a fill was split.

### Candle data (Binance and Coinbase)

Candles come from public market endpoints that need no API key: Binance's [USDⓈ-M futures](https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info) for crypto perps, and Coinbase's [Advanced Trade](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/public/get-public-product-candles) for spot and for perps Binance does not list. The browser never calls either; it asks `GET /trades/{id}/candles`, and the backend fetches and normalizes the data.

|Source behavior|How we handle it|
|---|---|
|Both offer 1m, 5m, 15m, 1h, 4h and 1d|The app uses those six, so 4h needs no workaround|
|Up to 1,500 candles per request on Binance, fewer than 350 on Coinbase|The backend splits longer ranges, and refuses more than 1,500 candles|
|Coinbase may return candles before the requested start|The backend keeps a candle that was under way at `from` and drops the rest|
|Intervals with no trades have no candle; data may be incomplete|The chart accepts gaps. **Proposed:** place a fill that has no candle on the previous one and keep its exact time in the tooltip|
|Volume is in coins, except contracts for a Coinbase perpetual|The chart does not show volume; label it by source if it ever does|
|A perp trade may only have a spot product|The response says `source` and `market_type`. The chart is labelled, for example "Binance BTCUSDT (perp)" or "Coinbase BTC-USD (spot)". Fills may sit slightly outside a candle (Binance prices are in USDT); PnL is unaffected|

- **Even context.** The chart asks for 150 candles before the open and 150 after the close (fewer when the trade is recent, since nothing exists after now; an open trade follows the present). A very long trade gets less so one request fits 1,400 candles. Panning to within 50 candles of either end loads the next 300 there, older or newer (never past now; each direction stops after 10 requests). The chart first opens zoomed out to twice the width of the trade with its padding, centred on the trade (`ZOOM_OUT` in `features/chart/interval.ts`).
- **Match instruments explicitly.** The backend maps each instrument to a product (see the backend plan, Market data). Never match on ticker alone, since the same letters can mean a different asset. Real-world-asset contracts, such as `ANT` in your sample, get no chart.
- **No match:** the response has `supported: false` and a `reason`; show "No chart data for this instrument". SL and TP stay editable in the form (T-6).
- **Source unreachable:** show the price source error. Another source is not substituted.
- **Day boundaries:** 4h and 1D candles start on UTC boundaries, so a daily candle begins the previous evening in ET and must still be labelled with the right day.
- **Storage (decided):** candles are never stored. They are fetched when the journal page opens, and the backend keeps them in memory only.

### Timeframes

- Proposed set: 1m, 5m, 15m, 1h, 4h, 1D.
- Open on the smallest timeframe that shows the whole trade in roughly 150 candles or fewer, with padding on both sides.
- Disable timeframes with no data for the trade and say why.
- Without candles, hide only the chart.

### Risk-reward tool and journal sync (T-4, T-5)

The chart and the journal form show the same values and save through the same path.

|Situation|Behavior|
|---|---|
|Entry, SL and TP known|Risk and reward zones. The SL and TP prices sit on the price axis in the stop's and target's colors while the tool is on. The SL, TP and RR labels (percent and $ distance) show only on hover or while dragging, to the right of the zone|
|Three of entry, SL, TP, Expected RR (**decided**)|Any three give the fourth: SL and RR give TP (the server's `take_profit_from_rr`); TP and RR give SL, worked out in the browser and drawn dashed. Entry plus one other value draws nothing|
|Only SL or only TP|**Built:** no tool until a third value is known (the above row). The "Add TP" and "Add SL" handles are not built|
|Neither|**Built:** no tool, with a hint. A "Set SL / TP" button is not built|
|Dragging|Live preview of RR, computed in the browser|
|Release|Save only the changed field; its source becomes Manual. **Undo is not built**|
|Estimated value|Dashed line and "est." label; dragging converts it to Manual|
|Typed in the form|Chart updates after the save returns|
|Reset to automatic|Send `null` (S-6)|
|Stop dragged past entry|**Proposed:** block it on the chart; typing it is still allowed and R follows the requirements|
|Expected RR or R overridden|**Decided in F5:** when a drag leaves both levels real, your own Expected RR is cleared in the same edit (`expected_rr: null`). A level that was worked out from your ratio follows the drag instead, so the ratio holds. An R override is kept and not marked yet|

- **Colors (decided in F5).** Candles have black outlines: up candles are white, down candles `#2962ff`. The stop loss is `#2962ff` and the take profit `#b2b5be`, on the zones, lines, grips and price-axis tags. Fill arrows stay green (buy) and red (sell), from the theme. Candle and RR colors are fixed, not theme tokens (`features/chart/colors.ts`), so the other cues are the SL and TP words and the arrow shapes.
- **Off by default.** An "RR tool" toggle above the chart draws it; it is off again each time a trade opens, and not remembered. While off, nothing is drawn or draggable and the price axis ignores SL and TP.
- Round dragged prices to the instrument's precision and send them as strings.
- Horizontally, the zones span from the open time to the close time (or the latest candle).
- Drawings are not saved yet, so label the drawing toolbar "not saved".

## Calendar

Built in F6 (`features/calendar/`). shadcn/ui is enough: its [Calendar is built on React DayPicker](https://ui.shadcn.com/docs/components/calendar), which accepts a custom `DayButton`. No scheduler library (FullCalendar and similar) is needed, since there are no timed events.

|Requirement|Approach|
|---|---|
|K-1 pick months|A Popover with a year and 12 month buttons. One click shows that month, a second adds everything between, within 12. They live in the address as `from_month` and `to_month`; none chosen asks for them. One DayPicker per month, oldest first. One month is centered, two share a centered row, and from three there are rows of three. A month is never narrower than 22rem, so rows of three need a window about 1410px wide or more, and fewer fit in a narrower one|
|K-2 day colors|A custom day button with a circle showing the total to the nearest dollar, or R to one place (the month header and hover card keep full precision): green, red or yellow, with a sign (yellow is break-even; screen readers hear the word). The server decides the color (`net_pnl_outcome`, `r_outcome`), so the break-even band uses exact decimals|
|K-3 $ or R|A `$ / R` toggle group, remembered in `localStorage`. A "!" marks a day where only some trades have R; a day with none shows a dash|
|K-4 period total|Click one day, then another; a third click starts over. The totals come from `GET /trades/summary` for those days, so the browser adds nothing and `decimal.js` isn't needed. Shift-click and drag were dropped for two clicks|
|K-5 totals and day list|Each month header has its total and trade count. Hovering a day shows a hover card of its totals and first 8 trades (`GET /trades` for that day). The period bar can list its trades, and a click opens the journal drawer|

- The list's filters apply, shared through the address, except the date range and "which date": the months and days pick those. Days always group by close date in ET.
- Weeks start on Sunday, and weekends look like any other day.
- The selected days live in component state and are cleared when the months change or on Escape. Saving a journal edit refreshes the calendar.
- Treat days as `YYYY-MM-DD` ET strings. `new Date("2026-11-01")` reads as UTC and shows the previous day in Toronto.
- Imported winners have no R until you enter a stop loss, so R mode shows gaps and the "!" mark.
- DayPicker v10 [renamed the package](https://daypicker.dev/upgrading) to `@daypicker/react` and removed old class names and event props. The shadcn Calendar added in F3 imports `react-day-picker` 10, so that is what is installed.
- The date range filter in the list view (L-5) uses the same Calendar in range mode.

## UI and components

### shadcn/ui setup

- shadcn now [defaults new projects to Base UI](https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default); Radix is still supported. Use Base UI, and watch for older examples written for Radix.
- Components are copied into `components/ui/`. Keep edits there small so updates can be merged.
- Components needed: Sidebar, Button, Table, Pagination, Calendar, Popover, Sheet, Dialog, Alert Dialog, Alert, Form fields, Input, Textarea, Combobox, Select, Toggle Group, Tabs, Badge, Tooltip, Hover Card, Skeleton, Toast, Dropdown Menu.
- Icons: Lucide.

### Pages

|Route|Contents|
|---|---|
|`/login`|Password form; handles the rate-limit error|
|`/portfolio`|Cumulative net PnL line chart with 7D, 30D, 6M, YTD, 1Y and 5Y ranges (`?range=`); the default page, and `/` redirects here|
|`/trades`|List view: open and past tables, filters, totals|
|`/trades?view=calendar`|Month calendars, period totals; `from_month` and `to_month` choose the months|
|`/trades?trade=<id>`|The list with one trade's drawer over it: fields, chart, fills, journal|
|`/connections`|List, add, rename, delete|
|`/connections/$connectionId/import`|Choose CSV files, review rows, import|

The shell has the side panel (tall Portfolio, Trades and Connections links, then Mask, log out and, at the very bottom, server status) and a banner for stale or failed data (I-5), fed by `GET /status` on a timer. The side panel is white under the ₿ logo and "Defcoin One"; the current page is filled black and a hover is grey. A healthy server reads "System Operational" in green.

### Masking

For screenshots and showing the app, **Mask** (closed eye) in the side panel turns money amounts and position sizes into `****`; **Unmask** (open eye) brings them back. The choice is kept in `localStorage`.

- **Hidden:** net, gross and unrealized PnL, fees, funding, initial risk, size, fill quantities and fees, the calendar's dollar totals and day circles, the Portfolio chart's dollar axis, total and tooltip, the RR tool's dollar amounts and quantities in the import review.
- **Shown:** prices, PnL %, return on margin and equity, R, win rate, win and loss counts, outcomes. Green and red stay.
- Net PnL can't be edited while masked, since its editor would show it.
- **Not covered:** the CSV export, and your own text and screenshots in the journal.
- Wrap new amounts in `components/Private.tsx`; for plain strings and canvas drawing, use `useMasked()` from `lib/mask.ts`.

### List view

Built in F3. A large List / Calendar switch sits centered at the top; open and past trades have their own tables (L-1).

- **Table:** TanStack Table v9 in manual mode (column visibility and sorting features): the server sorts, filters and pages (L-3 to L-5). Older v8 examples don't apply.
- **Columns:** every trade field. Asset is pinned and the header is sticky (L-2). Each table has its own Columns popup to show, hide and reorder the rest, by dragging a row (dnd-kit, so the others slide aside) or from its handle with space and the arrow keys; the table takes the new order on drop; all are on by default except return on margin and equity, which CSV data can't fill. Stop loss and take profit show their source (S-6).
- **Asset icons:** coin logos from `@web3icons/core`, copied to `public/icons/` by `pnpm generate` (not committed), so the browser loads only those on screen, from this site. Real-world assets and coins without a logo show a letter, since a ticker alone can name an unrelated coin.
- **Tags and color:** each asset carries a Perpetual (blue) or Spot (orange) tag, also in the asset filter. Direction is an outlined tag with an arrow (Long green, Short red); Outcome is a filled tag (Win green, Loss red, Break-even yellow); both columns are centered. Net PnL, %, returns and R take the outcome's color and keep their sign (O-2).
- **Numbers:** money to 2 places, prices at the row's `price_decimals`, quantities in full. Blanks show a dash. Unrealized PnL (L-8, built) shows on open rows and in the drawer header with the time of its price, from `GET /trades/unrealized`, asked again every 30 seconds. The server calculates it; the browser only formats it. A trade that can't be priced shows a dash whose tooltip says why, and a perpetual priced from spot says "spot".
- **Dates:** a Date Format dropdown offers `2026-05-04 14:30`, `Mon, May 4 2026, 14:30` or `Mon, May 4 2026, 2:30 PM`, always ET.
- **Filters** (past trades and their totals only): date range by close or open date (a Calendar in range mode, with This week (Sunday to Saturday) and This month buttons for the current ones in ET, and 7d, 30d and 90d buttons for the days ending today), asset, direction, outcome, strategy and connection. The connection list holds current connections; trades from deleted ones show under "All".
- **State:** view, filters, sort, page and page size live in the URL, so Back and reload restore them. Each table's columns and order, the date format and masking are kept in `localStorage`.
- Sorting: first click descending, then ascending. Each table has its own sort. Past trades page at 25, 50 (default) or 100; open trades are not paged. With at most 100 rows a page, no row virtualization is needed.
- Totals come from `GET /trades/summary`, never from the visible page (L-6).
- **Opening a trade (F4):** a click on a row, or on the asset for keyboard users, opens its drawer.
- **Editing in place (F4):** a click on stop loss, take profit, Expected RR, a result, Outcome, Strategy, Mistakes or Went well edits that cell without opening the trade. Enter or clicking away saves, Escape cancels, and a toast in the bottom right confirms it. The Notes cell opens the drawer at the notes. Outcome is changed by clicking its tag. Values you set are marked with a grey M; stop loss and take profit keep their source in words.
- **Export (F4):** Export CSV, beside the past trades' column picker, downloads `GET /export/trades.csv` with the current filters and sort: every matching closed trade, not just the page on screen (R-3). It holds the columns shown, in their order, under the API's names (Asset gives `asset` and `contract_type`; the M and Est. marks are left out). Values are raw: unrounded numbers, duration in seconds, ET times with their offset. Notes are whole, with image addresses rather than pictures.

### Trade details and journal

Built in F4, as a wide drawer over the list (`features/journal/`). Back, Escape, × or a click outside closes it, and the address (`?trade=`) reopens it after a reload.

- Layout: a header with the result, outcome and save state; the trade's facts; then your fields on the left and the chart (`features/chart/`, loaded as its own chunk) above the fills on the right.
- Each overridable field shows its source (Manual, Exchange, Est., Auto) and a reset button. Leaving a value as it was saves nothing, so a calculated value never becomes an override by accident; emptying your own value resets it.
- Open price, close price and size are read-only. Net PnL, %, returns, R and Outcome can be overridden only on closed trades.
- A trade flagged `merged_journals` has a "Mark reviewed" button, which sends `merged_journals_reviewed: true`.
- The list shows fills. The order list and the cancelled SL/TP toggle (T-1) arrive with API sync.
- Strategy suggests earlier entries and accepts new ones. As you type, the text goes to `GET /strategies?search=` (debounced) and its results show in the order returned.

### Autosave (L-7)

Nothing typed should be lost, so every edit, from the drawer or a table cell, goes through one queue (`saveQueue.ts`).

- Text saves about 1 second after you stop typing; numbers on blur or Enter, and chart edits on release. Closing the drawer saves at once.
- One request at a time per trade, because each save raises `version` (0 before the first save). Edits made while one is in flight go in the next. List rows carry `journal_version`, so a cell can save without opening the trade.
- The drawer shows Saving, Saved or Not saved; table edits also toast. Network and server errors retry; refusals (4xx) don't.
- Unsent changes stay in `localStorage` until the server confirms them, and are sent after a reload or new login. Closing the tab or logging out with unsent changes warns first; logout then discards them.
- On a 409, if the server already holds your values it counts as saved. Otherwise a dialog shows yours and the saved ones, with Keep mine or Use saved.
- A trade that was merged away shows its unsent text to copy or discard.

### Notes editor (T-7)

CodeMirror 6, with our own live preview in `features/journal/notes/` (decided in F4, replacing Tiptap, which can't show Markdown symbols).

- The line with the cursor shows its Markdown symbols; other lines, and the whole note once you leave it, render. The saved text is exactly what you typed.
- Renders headings, bold, italic, strikethrough, inline code, code blocks, quotes, lists, links and images. Anything else stays as text. Enter continues a list, Tab indents a list item, and Ctrl+B, I and K add bold, italic and a link.
- Nothing from the note is turned into HTML. Only `http`, `https` and `mailto` links can be clicked, and only this app's image addresses are drawn.
- Pasting or dropping an image checks its type (PNG, JPEG, GIF, WebP) and size (8,000,000 bytes), shows a placeholder that is never saved, uploads to `POST /trades/{id}/images` and inserts `![screenshot](/api/v1/images/{id})`. Never store base64 or temporary R2 URLs.
- Opening a note draws each such line as `<img>`; the backend redirects it to a short-lived R2 link. Click to enlarge. Removing the line keeps the file.
- Drag an image's bottom right corner to resize it, up to the width of the editor. The width is saved in the Markdown as Obsidian writes it, `![screenshot|420](…)`; delete the `|420` to go back to the default size.

### Connections and import

- **Page (built in F1):** a table of nickname, exchange and how it collects (CSV upload, API sync), with Add, Rename and Delete in dialogs. The exchange is chosen in the Add dialog; there is no separate list of exchanges. No date columns until the backend sets `last_success_at`. No toasts: the changed row is the confirmation.
- **Import page (built in F2):** an Import CSV button on each connection whose exchange supports CSV opens `/connections/$connectionId/import`, with a link back.
- Build the credential form from `GET /exchanges` field definitions (C-1), so a new exchange needs no screen change (C-5).
- Secret inputs are cleared after submit and never cached or stored.
- A setting's help text (`description`) shows under its input. When an exchange has `can_test`, Add stays disabled until `POST /connections/test` passes for the latest settings: the browser first checks the setting's `pattern` and sends nothing that cannot pass, then asks the server. A value shaped like a private key is cleared and never sent. The result shows beside the form: a green check with "Connection Successful", or a red x in a circle with the exchange's message. If the check cannot run, the x line says so and Add stays blocked with a Retry.
- Offer Test before saving and Replace key (C-3), rename (C-2), and Sync now once API sync is on (I-1).
- Delete uses an Alert Dialog with an unchecked "also erase trades" box (C-4).
- Import: drop one or more CSVs and parse each (`POST /connections/{id}/csv/parse`), review the rows, counts and warnings, tick the fills, then send them to `POST /connections/{id}/import` (I-8, I-9). Fills go back exactly as parsed.
    - `new` rows start ticked. `duplicate` and `changed` rows start unticked. `skipped` and `invalid` rows can't be ticked. The old values of a `changed` row aren't shown, since the API doesn't return them.
    - All files share one table, filtered by status and paged 100 rows at a time in the browser. A fill repeated in a later file shows as `duplicate`. The same ID with different values in two files can't be ticked until one file is removed.
    - One import sends at most 10,000 fills. The result shows the added, updated and already stored counts.
    - Nothing from a file is kept in browser storage; leaving the page discards the review.

### Look and states

- Define theme tokens for win, loss, break-even, long and short. Always show a word or sign as well.
- Use tabular numbers and right-align numeric columns.
- Every data view has loading, empty and error states. Blank values show a dash, never zero.
- Desktop first; support widths from about 1280px.

## Data, time and numbers

```mermaid
flowchart LR
  UI[Pages and chart] --> Q[TanStack Query cache]
  UI --> S[Save queue]
  S --> C[Generated API client]
  Q --> C
  C -->|/api/v1, same origin, cookie| R[Vercel rewrite]
  R --> B[FastAPI]
```

- **Client.** Generate with `@hey-api/openapi-ts`, including its [TanStack Query plugin](https://heyapi.dev/openapi-ts/plugins/tanstack-query). Pin the exact version.
- **State.** Server data lives in the query cache, filters in the URL, and the rest in component state. No global store.
- **Forms (decided).** React Hook Form with Zod and `@hookform/resolvers` for login, connections and journal numbers. Import `z` from `lib/zod`, which turns off code generation that the Content Security Policy blocks.
- **Decimals (N-2).** Keep API strings. Format with `Intl.NumberFormat`; use `decimal.js` for the few browser sums. Convert to numbers only to draw the chart. Trade math stays on the server, apart from the RR drag preview.
- **Time (N-1).** One `lib/time.ts` formats everything in `America/New_York`, labelled ET. It uses the browser's `Intl` (decided in F2); add `date-fns` and `@date-fns/tz` as direct dependencies when a phase needs date math. Calendar days are converted for the date picker by their year, month and day only. Never rely on the computer's own time zone.

## Security and hosting

- A route guard calls `GET /auth/session`. Any 401 sends you to login and returns you afterwards, keeping drafts.
- The session cookie is HttpOnly; the app stores no password, token or exchange secret (A-2, A-4). No secret goes into a `VITE_` variable.
- `vercel.json` needs the `/api` rewrite first, then the single-page fallback.
- The Content Security Policy is set in `vercel.json`, and `pnpm preview` sends the same headers. `img-src` also allows `https://*.r2.cloudflarestorage.com` (any R2 account, decided in F4), because image requests redirect there.
- Send `Cache-Control: no-store` on API responses so the Vercel CDN keeps no private data.
- Vercel [times out proxied requests at 120 seconds](https://vercel.com/docs/limits). Test an image upload close to 8 MB through the rewrite; I did not confirm a body size limit.
- **Decided:** no preview deployments. GitHub Actions deploys production after approval, and Vercel's Git deploys are off (`git.deploymentEnabled`).
- Local development uses the Vite proxy. The backend must accept the local origin in development.

## Libraries and tooling

Versions are the latest on npm on Nov 28, 2026. Pin them in `pnpm-lock.yaml`, which holds the versions actually installed. Node is 26.x, and pnpm is pinned to 10 because Vercel has [open install problems with pnpm 12](https://github.com/vercel/vercel/issues/17434).

|Area|Package|Version|
|---|---|---|
|Core|`react`|19.3.1|
|Build|`vite`|8.4.0|
|Types|`typescript`|6.0.x (see below)|
|Styling|`tailwindcss`|4.3.5|
|Components|`shadcn` (CLI), `@base-ui/react`|4.23.1, 1.9.0|
|Routing|`@tanstack/react-router`|1.170.46|
|Server data|`@tanstack/react-query`|5.108.4|
|Tables|`@tanstack/react-table`|9.3.1|
|Calendar|`@daypicker/react` or `react-day-picker`|10.x|
|Portfolio chart|`recharts` (through shadcn's chart component)|pinned when added|
|Chart|`lightweight-charts`|5.4.0|
|Notes editor|`@codemirror/state`, `view`, `commands`, `language`, `lang-markdown`|6.7.6, 6.44.3, 6.11.2, 6.13.1, 6.5.3|
|Forms|`react-hook-form`, `zod`|7.92.0, 4.6.7|
|Numbers and dates|`decimal.js`, `date-fns`, `@date-fns/tz`|10.6.0, 4.4.0, 1.5.0|
|API client|`@hey-api/openapi-ts`|0.99.0|
|Asset icons|`@web3icons/core` (build time only)|4.0.62|
|Drag to reorder|`@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`|6.3.1, 10.0.0, 3.2.2|
|Format and lint|`@biomejs/biome`|2.6.9|
|Tests|`vitest`, `msw`, `@playwright/test`, Testing Library|5.1.2, 3.0.8, 1.65.1|

- **TypeScript.** 7.0 is out but [ships no programmatic API](https://blog.openreplay.com/upgrade-typescript-7/) until 7.1. The client generator depends on `typescript` as a library, so start on 6.0 and move later.
- **Formatting and lint (closes the backend plan's open item).** Biome does both with one config. Turn on its React hooks rules and Tailwind class sorting (check that rule's maturity). **Decided:** Biome. Its class sorting rule (`useTailwindSortedClasses`) is still in `nursery` with an unsafe fix, so it is off.
- **Scripts.** `generate`, `dev`, `build`, `format`, `lint`, `typecheck`, `test`, `e2e`.
- **CI.** Frozen install, generate client, `biome ci`, `tsc --noEmit`, Vitest, build, then Playwright against mocked APIs. Client generation and Playwright join the workflow when they are set up.

### Folder layout

```text
frontend/
  openapi.json
  vercel.json
  src/
    client/        generated, not committed
    routes/
    features/      auth/ connections/ trades/ calendar/ chart/ journal/ portfolio/
    components/    ui/ (shadcn), shared pieces
    lib/           time, money, query setup
    test/          mocks, fixtures
  e2e/
```

## Backend changes the front end needs

|Endpoint|Change|
|---|---|
|`GET /trades/{id}/candles`|**Built.** Uses the matched price source; accepts `from` and `to`; returns source, product, market type and available intervals, or `supported: false` with a reason|
|Instruments|**Built.** Explicit product mapping per price source (`instrument_market_data`); `GET /instruments/{id}/price` gives the current price, and `GET /trades/unrealized` prices the open trades|
|`PATCH /trades/{id}/journal`|Return the full recalculated trade and new `version`|
|`GET /trades/{id}`|Include price precision (with a fallback when unknown), value sources, review flags, close reason, and the TP derived from Expected RR|
|`GET /calendar`|Per day: net PnL, R, trade count, wins, losses, break-evens, count missing R|
|`GET /exchanges`|Field type, label, required flag, description and pattern for each setting, and `can_test`|
|Images|`GET /images/{id}` must work as an image source with the session cookie|

## Implementation plan

F0 to F6 and F8 are built and shipped as v1. F7 (polish) is still open. Update the Status column when a phase changes.

|Phase|Delivers|Done when|Needs backend|Status|
|---|---|---|---|---|
|F0. Foundations|Vite, shadcn, Biome, CI, rewrite, generated client, login, shell|Login works on Vercel|Phase 0|Done|
|F1. Exchanges and connections|Connections page: list, add (form built from `GET /exchanges`), rename, delete with optional erase|Add, rename and delete work from the browser|1, 2 (erase)|Done|
|F2. CSV import|CSV parse, row selection and import|Your sample imports from the browser|2|Done|
|F3. Trade list|Tables, filters, sort, paging, totals|5,000 trades load within 2 seconds (R-4)|4|Done|
|F4. Details and journal|Drawer, table editing, overrides, autosave, notes, images, export|No text lost on reload, offline or conflict tests; an 8 MB upload passes the rewrite|4|Done|
|F5. Chart|Spike and library decision first, then candles, fills, timeframes, drawings, RR sync|The 9 spike checks pass; a drag updates the journal and survives reload|4, 5 (candles)|Done|
|F6. Calendar|Months, $ and R, hover summary, period totals and trades|Totals match the list view, including daylight saving days|4|Done|
|F7. Polish|Empty and error states, keyboard use, theme|You log a week of trades without manual entry|5|Open|
|F8. Portfolio|`/portfolio` line chart of cumulative net PnL, range buttons, masking; made the default page|Ranges match the trade list's totals; `/` and login land on it|`GET /portfolio/pnl`|Done|

**Not in F2:** the sync log and the stale-data banner (I-5). `GET /sync-runs` is still a stub and the banner needs sync data (backend phase 6), so schedule both with API sync.

### Tests that matter most

- Save queue: rapid edits, failure and retry, 409, leaving the page.
- Time: ET grouping and display on a computer set to another zone, across daylight saving changes.
- Numbers: no precision loss from API string to screen and back.
- RR: long and short, rounding, override rules, reset to automatic.
- Calendar: Shift-click and drag across months, combined totals.
- End to end: login, import, open trade, edit, drag RR, reload.

### Risks

|Risk|Response|
|---|---|
|Chart library falls short|Spike at the start of F5; keep it behind the wrapper|
|A source lacks an asset or has gaps|Say so on the chart; the page works without candles|
|Spot and perpetual prices differ|Label the source and market type|
|Markdown loses formatting|The text is the document, so nothing rewrites it|
|Fast-moving libraries (Table v9, DayPicker v10, Base UI)|Pin versions; prefer current docs|
|Autosave conflicts between chart and form|One save queue|

## Open questions

|#|Question|Proposed answer|
|---|---|---|
|1|Which chart library?|**Decided:** Lightweight Charts 5.4. KLineChart is the fallback if the browser checks fail|
|2|Candle source|**Decided:** Binance USDⓈ-M futures for crypto perps, Coinbase Advanced Trade for spot and for perps Binance lacks. No fallback when a source is unreachable; TradFi and other unsupported instruments show no chart|
|3|Which timeframes do you use? How far back must 1m work?|1m, 5m, 15m, 1h, 4h, 1D|
|4|Should an RR drag save at once, or wait for a Save button?|Save on release, with Undo|
|5|After a drag, what happens to overridden Expected RR or R?|Clear Expected RR; keep R and mark it|
|6|May the chart move a stop to the profit side (for example, a trailed stop)?|No; the journal holds the initial stop used for R|
|7|Which drawing tools must v1 have beyond the three? Do you need indicators such as EMA or VWAP? (A measure tool was added; see the chart section.)|Three tools, no indicators|
|8|Notes: formatted editor, or Markdown with a preview?|**Decided:** Markdown with live preview, like Obsidian|
|9|Dark mode, light mode or both?|**Decided:** light only for now|
|10|Calendar: week start, weekends, weekly totals? How many months at once?|**Decided:** Sunday start, show weekends, no weekly totals, up to 12 consecutive months|
|11|What screen sizes do you use?|1280px and wider|
|12|Biome, or ESLint with Prettier?|**Decided:** Biome|