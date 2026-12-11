import { formatMoney, formatR } from "@/lib/money";

/** What a day shows: net PnL in dollars, or R. */
export type Unit = "usd" | "r";

export const amountOf = (totals: { net_pnl: string | null; r: string | null }, unit: Unit) =>
  unit === "usd" ? totals.net_pnl : totals.r;

/** A blank is a dash, never zero. */
export const formatUnit = (value: string | null, unit: Unit) => {
  if (value === null) return "—";
  return unit === "usd" ? formatMoney(value, { signed: true }) : formatR(value);
};

/** The color of a total, from its sign. */
export function signColor(value: string | null) {
  if (value === null || Number(value) === 0) return undefined;
  return value.startsWith("-") ? "text-loss" : "text-win";
}
