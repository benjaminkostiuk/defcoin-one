import type { ListTradesData } from "@/client/types.gen";
import { MONTH_PATTERN } from "@/features/calendar/months";
import { z } from "@/lib/zod";

// What the trades page keeps in its address, and the API queries that follow from it.
type Query = NonNullable<ListTradesData["query"]>;
export type SortField = NonNullable<Query["sort"]>;
export type SortOrder = NonNullable<Query["order"]>;
export type Sort = { sort: SortField; order: SortOrder };

const SORT_FIELDS = [
  "opened_at",
  "closed_at",
  "duration_seconds",
  "size",
  "open_price",
  "close_price",
  "stop_loss",
  "take_profit",
  "initial_risk",
  "gross_pnl",
  "fees",
  "funding",
  "net_pnl",
  "pnl_pct",
  "return_on_margin_pct",
  "return_on_equity_pct",
  "r_multiple",
  "expected_rr",
] as const satisfies readonly SortField[];

export const isSortField = (value: string): value is SortField =>
  (SORT_FIELDS as readonly string[]).includes(value);

export const PAGE_SIZES = [25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 50;
// The most the API returns. There is at most one open trade per instrument and connection.
const ALL_OPEN = 500;

// A mistyped address falls back to the default instead of breaking the page.
const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

const order = z.enum(["asc", "desc"]);

export const tradesSearch = z.object({
  view: optional(z.literal("calendar")),
  // The trade whose drawer is open.
  trade: optional(z.guid()),
  instrument_id: optional(z.guid()),
  connection_id: optional(z.guid()),
  direction: optional(z.enum(["long", "short"])),
  outcome: optional(z.enum(["win", "loss", "breakeven"])),
  strategy: optional(
    z
      .string()
      .min(1)
      .max(200)
      .regex(/^\P{Cc}*$/u),
  ),
  // The calendar's months, as "YYYY-MM", both included.
  from_month: optional(z.string().regex(MONTH_PATTERN)),
  to_month: optional(z.string().regex(MONTH_PATTERN)),
  date_field: optional(z.literal("opened")),
  from_date: optional(z.iso.date()),
  to_date: optional(z.iso.date()),
  sort: optional(z.enum(SORT_FIELDS)),
  order: optional(order),
  open_sort: optional(z.enum(SORT_FIELDS)),
  open_order: optional(order),
  page: optional(z.int().min(1).max(1_000_000)),
  page_size: optional(z.literal(PAGE_SIZES)),
});

export type TradesSearch = z.infer<typeof tradesSearch>;

export const NO_FILTERS = {
  instrument_id: undefined,
  connection_id: undefined,
  direction: undefined,
  outcome: undefined,
  strategy: undefined,
  date_field: undefined,
  from_date: undefined,
  to_date: undefined,
} satisfies TradesSearch;

/** The filters on past trades, shared by their list and their totals. */
export function filtersOf(search: TradesSearch) {
  const { instrument_id, connection_id, direction, outcome, strategy, from_date, to_date } = search;
  // Which date is meant matters only once there is a date.
  const date_field = from_date || to_date ? search.date_field : undefined;
  return {
    instrument_id,
    connection_id,
    direction,
    outcome,
    strategy,
    date_field,
    from_date,
    to_date,
  };
}

/** The filters that don't say when. The calendar's months and days do that. */
export function scopeOf(search: TradesSearch) {
  const { instrument_id, connection_id, direction, outcome, strategy } = search;
  return { instrument_id, connection_id, direction, outcome, strategy };
}

export const NO_SCOPE = {
  instrument_id: undefined,
  connection_id: undefined,
  direction: undefined,
  outcome: undefined,
  strategy: undefined,
} satisfies TradesSearch;

export const hasScope = (search: TradesSearch) =>
  Object.values(scopeOf(search)).some((value) => value !== undefined);

export const hasFilters = (search: TradesSearch) =>
  Object.values(filtersOf(search)).some((value) => value !== undefined);

export const pastSort = (search: TradesSearch): Sort => ({
  sort: search.sort ?? "closed_at",
  order: search.order ?? "desc",
});

export const openSort = (search: TradesSearch): Sort => ({
  sort: search.open_sort ?? "opened_at",
  order: search.open_order ?? "desc",
});

export const pastQuery = (search: TradesSearch) => ({
  ...filtersOf(search),
  ...pastSort(search),
  status: "closed" as const,
  page: search.page ?? 1,
  page_size: search.page_size ?? DEFAULT_PAGE_SIZE,
});

/** Every past trade the filters match, in the table's order. Pages don't apply. */
export const exportQuery = (search: TradesSearch) => ({
  ...filtersOf(search),
  ...pastSort(search),
  status: "closed" as const,
});

export const openQuery = (search: TradesSearch) => ({
  ...openSort(search),
  status: "open" as const,
  page_size: ALL_OPEN,
});
