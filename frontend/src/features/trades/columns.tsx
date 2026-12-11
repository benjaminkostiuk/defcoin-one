import { createContext, type ReactNode, useContext } from "react";
import type { TradeRow } from "@/client/types.gen";
import { Badge } from "@/components/ui/badge";
import { AssetIcon } from "@/features/trades/AssetIcon";
import { DirectionTag, MarketTag, OUTCOMES, OutcomeTag } from "@/features/trades/tags";
import {
  formatDecimal,
  formatMoney,
  formatPercent,
  formatPrice,
  formatR,
  formatRatio,
} from "@/lib/money";
import { type DateStyle, formatDateTimeET, formatDuration, formatTradeTimeET } from "@/lib/time";

export type TableKind = "open" | "past";

export type TradeColumn = {
  /** Also the API's sort field, for the columns that can be sorted. */
  id: string;
  label: string;
  /** Left out of the other table. */
  only?: TableKind;
  numeric?: boolean;
  centered?: boolean;
  cell: (trade: TradeRow) => ReactNode;
};

export const DateStyleContext = createContext<DateStyle>("numeric");

const DASH = "—";
const LEVEL_SOURCES = { manual: "Manual", exchange: "Exchange", estimated: "Est." };
const CLOSE_REASONS = { trade: "Trade", liquidation: "Liquidation", settlement: "Settlement" };
const REVIEW_FLAGS: Record<string, string> = {
  incomplete_history: "Incomplete history",
  merged_journals: "Merged journals",
};

/** A blank value is a dash, never zero. */
const orDash = (value: string | null, format: (value: string) => string) =>
  value === null ? DASH : format(value);

function Time({ timestamp }: { timestamp: string | null }) {
  const style = useContext(DateStyleContext);
  if (timestamp === null) return DASH;
  return (
    <span title={`${formatDateTimeET(timestamp)} ET`}>{formatTradeTimeET(timestamp, style)}</span>
  );
}

function Price({ value, decimals }: { value: string | null; decimals: number }) {
  if (value === null) return DASH;
  // Averages are rounded for display; hovering shows them in full.
  return <span title={formatDecimal(value)}>{formatPrice(value, decimals)}</span>;
}

/** A stop loss or take profit, with where it came from (S-6). */
function Level({ trade, name }: { trade: TradeRow; name: "stop_loss" | "take_profit" }) {
  const source = trade.sources[name];
  return (
    <>
      {source && (
        <span className="mr-1.5 text-muted-foreground text-xs">{LEVEL_SOURCES[source]}</span>
      )}
      <Price value={trade[name]} decimals={trade.price_decimals} />
    </>
  );
}

/** A result takes the color of the trade's outcome (O-2). Its sign says the same. */
function Result({
  trade,
  value,
  format,
}: {
  trade: TradeRow;
  value: string | null;
  format: (value: string) => string;
}) {
  if (value === null) return DASH;
  return (
    <span className={trade.outcome ? OUTCOMES[trade.outcome].text : undefined}>
      {format(value)}
    </span>
  );
}

function Text({ value }: { value: string | null }) {
  if (!value) return DASH;
  return (
    <span className="block max-w-56 truncate" title={value}>
      {value}
    </span>
  );
}

const money = (value: string | null) => orDash(value, formatMoney);
const signedMoney = (value: string) => formatMoney(value, { signed: true });

// In their default order. The first column stays put and can't be hidden.
export const COLUMNS: TradeColumn[] = [
  {
    id: "asset",
    label: "Asset",
    cell: ({ instrument }) => (
      <span className="flex items-center gap-1.5">
        <AssetIcon instrument={instrument} />
        <span className="font-medium">{instrument.base_asset}</span>
        <MarketTag contractType={instrument.contract_type} />
      </span>
    ),
  },
  {
    id: "direction",
    label: "Direction",
    centered: true,
    cell: ({ direction }) => <DirectionTag direction={direction} />,
  },
  {
    id: "outcome",
    label: "Outcome",
    centered: true,
    only: "past",
    cell: ({ outcome }) => (outcome ? <OutcomeTag outcome={outcome} /> : DASH),
  },
  {
    id: "opened_at",
    label: "Opened (ET)",
    cell: (trade) => <Time timestamp={trade.opened_at} />,
  },
  {
    id: "closed_at",
    label: "Closed (ET)",
    only: "past",
    cell: (trade) => <Time timestamp={trade.closed_at} />,
  },
  {
    id: "net_pnl",
    label: "Net PnL",
    only: "past",
    numeric: true,
    cell: (trade) => <Result trade={trade} value={trade.net_pnl} format={signedMoney} />,
  },
  {
    id: "r_multiple",
    label: "R",
    only: "past",
    numeric: true,
    cell: (trade) => <Result trade={trade} value={trade.r_multiple} format={formatR} />,
  },
  {
    id: "pnl_pct",
    label: "PnL %",
    only: "past",
    numeric: true,
    cell: (trade) => <Result trade={trade} value={trade.pnl_pct} format={formatPercent} />,
  },
  {
    // There is no price source yet, so this stays blank (L-8).
    id: "unrealized_pnl",
    label: "Unrealized PnL",
    only: "open",
    numeric: true,
    cell: () => DASH,
  },
  {
    id: "duration_seconds",
    label: "Duration",
    only: "past",
    numeric: true,
    cell: ({ duration_seconds }) =>
      duration_seconds === null ? DASH : formatDuration(duration_seconds),
  },
  { id: "size", label: "Size", numeric: true, cell: ({ size }) => formatDecimal(size) },
  {
    id: "open_price",
    label: "Entry",
    numeric: true,
    cell: (trade) => <Price value={trade.open_price} decimals={trade.price_decimals} />,
  },
  {
    id: "close_price",
    label: "Exit",
    only: "past",
    numeric: true,
    cell: (trade) => <Price value={trade.close_price} decimals={trade.price_decimals} />,
  },
  {
    id: "stop_loss",
    label: "Stop loss",
    numeric: true,
    cell: (trade) => <Level trade={trade} name="stop_loss" />,
  },
  {
    id: "take_profit",
    label: "Take profit",
    numeric: true,
    cell: (trade) => <Level trade={trade} name="take_profit" />,
  },
  {
    id: "expected_rr",
    label: "Expected RR",
    numeric: true,
    cell: ({ expected_rr }) => orDash(expected_rr, formatRatio),
  },
  {
    id: "initial_risk",
    label: "Initial risk",
    numeric: true,
    cell: ({ initial_risk }) => money(initial_risk),
  },
  {
    id: "gross_pnl",
    label: "Gross PnL",
    only: "past",
    numeric: true,
    cell: ({ gross_pnl }) => orDash(gross_pnl, signedMoney),
  },
  { id: "fees", label: "Fees", numeric: true, cell: ({ fees }) => money(fees) },
  { id: "funding", label: "Funding", numeric: true, cell: ({ funding }) => money(funding) },
  {
    id: "return_on_margin_pct",
    label: "Return on margin",
    only: "past",
    numeric: true,
    cell: (trade) => (
      <Result trade={trade} value={trade.return_on_margin_pct} format={formatPercent} />
    ),
  },
  {
    id: "return_on_equity_pct",
    label: "Return on equity",
    only: "past",
    numeric: true,
    cell: (trade) => (
      <Result trade={trade} value={trade.return_on_equity_pct} format={formatPercent} />
    ),
  },
  {
    id: "close_reason",
    label: "Closed by",
    only: "past",
    cell: ({ close_reason }) => (close_reason ? CLOSE_REASONS[close_reason] : DASH),
  },
  {
    id: "connection",
    label: "Connection",
    cell: ({ connection }) => (
      <Text value={connection.deleted ? `${connection.nickname} (deleted)` : connection.nickname} />
    ),
  },
  { id: "strategy", label: "Strategy", cell: ({ strategy }) => <Text value={strategy} /> },
  { id: "mistakes", label: "Mistakes", cell: ({ mistakes }) => <Text value={mistakes} /> },
  { id: "went_well", label: "Went well", cell: ({ went_well }) => <Text value={went_well} /> },
  {
    id: "notes",
    label: "Notes",
    cell: ({ notes_preview }) => <Text value={notes_preview} />,
  },
  {
    id: "review_flags",
    label: "Review flags",
    cell: ({ review_flags }) =>
      review_flags.length === 0 ? (
        DASH
      ) : (
        <span className="flex gap-1">
          {review_flags.map((flag) => (
            <Badge key={flag} variant="secondary">
              {REVIEW_FLAGS[flag] ?? flag.replaceAll("_", " ")}
            </Badge>
          ))}
        </span>
      ),
  },
];

export type ColumnSettings = {
  /** Column IDs as arranged. Any left out keep their usual order, after these. */
  order: string[];
  hidden: string[];
};

export const DEFAULT_SETTINGS: Record<TableKind, ColumnSettings> = {
  open: { order: [], hidden: [] },
  // CSV data holds neither margin nor equity, so these would always be blank.
  past: { order: [], hidden: ["return_on_margin_pct", "return_on_equity_pct"] },
};

export const columnsFor = (kind: TableKind) =>
  COLUMNS.filter((column) => !column.only || column.only === kind);

/** One table's movable columns, arranged. The first column, the asset, is not one of them. */
export function orderedColumns(kind: TableKind, order: string[]) {
  const rank = ({ id }: TradeColumn) => (order.includes(id) ? order.indexOf(id) : order.length);
  // Sorting keeps ties as they were, so columns new since the order was saved stay in place.
  return columnsFor(kind)
    .slice(1)
    .sort((a, b) => rank(a) - rank(b));
}
