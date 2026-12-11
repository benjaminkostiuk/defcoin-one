import type { TradeRow } from "@/client/types.gen";
import { AssetIcon } from "@/features/trades/AssetIcon";
import { DirectionTag, OUTCOMES, OutcomeTag } from "@/features/trades/tags";
import { formatMoney, formatR } from "@/lib/money";

/** One trade in a few words: what it was and how it went. */
export function TradeLine({ trade }: { trade: TradeRow }) {
  const color = trade.outcome ? OUTCOMES[trade.outcome].text : undefined;
  return (
    <span className="flex items-center gap-2 tabular-nums">
      <AssetIcon instrument={trade.instrument} />
      <span className="font-medium">{trade.instrument.base_asset}</span>
      <DirectionTag direction={trade.direction} />
      <span className={`ml-auto ${color ?? ""}`}>
        {trade.net_pnl === null ? "—" : formatMoney(trade.net_pnl, { signed: true })}
      </span>
      <span className={`w-16 text-right ${color ?? ""}`}>
        {trade.r_multiple === null ? "—" : formatR(trade.r_multiple)}
      </span>
      {trade.outcome ? <OutcomeTag outcome={trade.outcome} /> : <span className="w-16" />}
    </span>
  );
}
