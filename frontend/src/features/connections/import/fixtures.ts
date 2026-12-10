import type { NormalizedFill, ParsedItem, ParseResponse } from "@/client/types.gen";

export const fill = (id: string, changes: Partial<NormalizedFill> = {}): NormalizedFill => ({
  external_id: id,
  instrument: {
    native_key: "perpetual_future:BTC",
    contract_type: "perpetual_future",
    base_asset: "BTC",
    settle_asset: "USD",
  },
  side: "buy",
  kind: "trade",
  quantity: "0.010000000000",
  price: "50100.500000000000",
  fee: null,
  liquidation_trigger_price: null,
  executed_at: "2026-01-05T15:10:00.250000Z",
  ...changes,
});

export const item = (
  line: number,
  status: ParsedItem["status"],
  value: NormalizedFill | string,
): ParsedItem =>
  typeof value === "string"
    ? { line, status, fill: null, message: value }
    : { line, status, fill: value, message: null };

export function parsed(items: ParsedItem[], warnings: string[] = []): ParseResponse {
  const count = (status: ParsedItem["status"]) =>
    items.filter((entry) => entry.status === status).length;
  return {
    items,
    warnings,
    counts: {
      new: count("new"),
      duplicate: count("duplicate"),
      changed: count("changed"),
      skipped: count("skipped"),
      invalid: count("invalid"),
    },
  };
}
