import { formatMoney, formatR, formatShortR, formatWholeMoney } from "@/lib/money";

/** What a day shows: net PnL in dollars, or R. */
export type Unit = "usd" | "r";

export const amountOf = (totals: { net_pnl: string | null; r: string | null }, unit: Unit) =>
  unit === "usd" ? totals.net_pnl : totals.r;

/** A blank is a dash, never zero. */
export const formatUnit = (value: string | null, unit: Unit, { short = false } = {}) => {
  if (value === null) return "—";
  if (unit === "r") return short ? formatShortR(value) : formatR(value);
  return short ? formatWholeMoney(value, { signed: true }) : formatMoney(value, { signed: true });
};

/** The color of a total, from its sign. */
export function signColor(value: string | null) {
  if (value === null || Number(value) === 0) return undefined;
  return value.startsWith("-") ? "text-loss" : "text-win";
}
