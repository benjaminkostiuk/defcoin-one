import type { TradeDetail, TradeRow } from "@/client/types.gen";
import type { Changes, Entry, Field, Target } from "@/features/journal/saveQueue";
import { parseDecimal, sameNumber } from "@/lib/decimal";
import { formatMoney, formatPercent, formatPrice, formatR, formatRatio } from "@/lib/money";

/** The calculated values you may override. */
export type NumberField =
  | "stop_loss"
  | "take_profit"
  | "expected_rr"
  | "net_pnl"
  | "pnl_pct"
  | "r_multiple"
  | "return_on_margin_pct"
  | "return_on_equity_pct";

export type TextField = "strategy" | "went_well" | "mistakes";

export const FIELD_LABELS: Record<Field, string> = {
  stop_loss: "Stop loss",
  take_profit: "Take profit",
  expected_rr: "Expected RR",
  net_pnl: "Net PnL",
  pnl_pct: "PnL %",
  r_multiple: "R",
  return_on_margin_pct: "Return on margin",
  return_on_equity_pct: "Return on equity",
  force_breakeven: "Outcome",
  strategy: "Strategy",
  went_well: "What went well",
  mistakes: "Mistakes",
  notes_md: "Notes",
  merged_journals_reviewed: "Merged journals",
};

export const SOURCE_LABELS = {
  manual: "Manual",
  exchange: "Exchange",
  estimated: "Est.",
  computed: "Auto",
};

type Rule = {
  /** Only a closed trade has results to override. */
  closedOnly: boolean;
  minimum?: "above-zero" | "zero";
  format: (value: string, trade: { price_decimals: number }) => string;
};

const price: Rule["format"] = (value, trade) => formatPrice(value, trade.price_decimals);
const result = (format: (value: string) => string): Rule => ({ closedOnly: true, format });

export const NUMBER_FIELDS: Record<NumberField, Rule> = {
  stop_loss: { closedOnly: false, minimum: "above-zero", format: price },
  take_profit: { closedOnly: false, minimum: "above-zero", format: price },
  expected_rr: { closedOnly: false, minimum: "zero", format: formatRatio },
  net_pnl: result((value) => formatMoney(value, { signed: true })),
  pnl_pct: result(formatPercent),
  r_multiple: result(formatR),
  return_on_margin_pct: result(formatPercent),
  return_on_equity_pct: result(formatPercent),
};

/** A field holding money, which masking hides and so can't be edited. */
export const isMoney = (field: Field) => field === "net_pnl";

/** What typing `text` over `shown` should save, if anything. */
export function numberChange(
  field: NumberField,
  text: string,
  shown: string | null,
  manual: boolean,
): { change?: string | null; error?: string } {
  const value = parseDecimal(text);
  if (value === null) return { error: "Enter a number" };
  // Emptying your own value goes back to the automatic one (S-6).
  if (value === "") return manual ? { change: null } : {};
  const { minimum } = NUMBER_FIELDS[field];
  if (minimum === "above-zero" && (value.startsWith("-") || value === "0")) {
    return { error: "Must be greater than zero" };
  }
  if (minimum === "zero" && value.startsWith("-")) return { error: "Must not be negative" };
  // Leaving a calculated value as it was must not turn it into an override.
  return sameNumber(value, shown) ? {} : { change: value };
}

export const targetOf = (trade: TradeRow | TradeDetail): Target => ({
  id: trade.id,
  version: trade.journal_version,
  name: trade.instrument.base_asset,
});

/** The trade with a confirmed save applied, which can arrive before the refetched data. */
export function latest<T extends TradeRow | TradeDetail>(trade: T, entry: Entry | undefined): T {
  const confirmed = entry?.confirmed;
  if (!confirmed || confirmed.journal_version <= trade.journal_version) return trade;
  return { ...trade, ...confirmed };
}

export const unsavedOf = (entry: Entry | undefined): Changes => ({
  ...entry?.sending,
  ...entry?.pending,
});

/** A number as it stands: what you typed if that is still on its way, else the server's. */
export function numberOf(trade: TradeRow | TradeDetail, changes: Changes, field: NumberField) {
  const unsaved = field in changes;
  const value = unsaved ? (changes[field] ?? null) : trade[field];
  const source = unsaved ? (value === null ? null : "manual") : trade.sources[field];
  return { value, source, unsaved };
}
