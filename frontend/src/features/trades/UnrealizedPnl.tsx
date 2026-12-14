import { useQuery } from "@tanstack/react-query";
import { listUnrealizedPnlOptions } from "@/client/@tanstack/react-query.gen";
import type { TradeRow } from "@/client/types.gen";
import { Private } from "@/components/Private";
import { OUTCOMES } from "@/features/trades/tags";
import { formatDecimal, formatMoney } from "@/lib/money";
import { formatClockET, formatDateTimeET } from "@/lib/time";

/** How often open trades are priced again. */
const REFRESH = 30_000;

const DASH = "—";

// The sign says the same as the color.
function colorOf(value: string): string | undefined {
  const amount = Number(value);
  if (amount === 0) return undefined;
  return amount > 0 ? OUTCOMES.win.text : OUTCOMES.loss.text;
}

/**
 * What an open trade has gained or lost at the current price, with the time of that price (L-8).
 * Every open trade is priced by one shared request, however many of these are on screen.
 */
export function UnrealizedPnl({ trade }: { trade: Pick<TradeRow, "id" | "instrument"> }) {
  const query = useQuery({ ...listUnrealizedPnlOptions(), refetchInterval: REFRESH });
  if (query.isPending) {
    return (
      <span role="status" aria-label="Loading unrealized PnL">
        …
      </span>
    );
  }
  if (!query.data) return <span title="Couldn't load the price">{DASH}</span>;

  const item = query.data.items.find(({ trade_id }) => trade_id === trade.id);
  if (!item) return DASH;
  const { unrealized_pnl, price, price_time } = item;
  if (unrealized_pnl === null || price === null) {
    return <span title={item.reason ?? undefined}>{DASH}</span>;
  }
  // A perpetual priced from the spot market is close, but not the same thing.
  const fromSpot = item.market_type === "spot" && trade.instrument.contract_type !== "spot";
  const asOf = price_time ? `, as of ${formatDateTimeET(price_time)} ET` : "";
  return (
    <span
      title={`${item.source} ${item.product_id} at ${formatDecimal(price)}${asOf}. Estimate without fees or funding.`}
      className="tabular-nums"
    >
      <span className={colorOf(unrealized_pnl)}>
        <Private>{formatMoney(unrealized_pnl, { signed: true })}</Private>
      </span>
      <span className="ml-1.5 font-normal text-muted-foreground text-xs">
        {price_time && `${formatClockET(price_time)} ET`}
        {fromSpot && " · spot"}
      </span>
    </span>
  );
}
