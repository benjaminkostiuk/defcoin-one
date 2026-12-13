import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import type { TradeDetail } from "@/client/types.gen";
import { LoadError } from "@/components/LoadError";
import { Skeleton } from "@/components/ui/skeleton";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { INTERVALS, type Interval } from "@/features/chart/interval";
import { type LevelInput, missingHint, resolveLevels } from "@/features/chart/levels";
import { TradeChart } from "@/features/chart/TradeChart";
import { useTradeCandles } from "@/features/chart/useTradeCandles";
import { numberOf, targetOf } from "@/features/journal/fields";
import { useSaveQueue } from "@/features/journal/JournalProvider";
import type { Changes } from "@/features/journal/saveQueue";
import { ApiError } from "@/lib/api";

const LABELS: Record<Interval, string> = {
  "1m": "1m",
  "5m": "5m",
  "15m": "15m",
  "1h": "1h",
  "4h": "4h",
  "1d": "1D",
};

const toNumber = (value: string | null) => (value === null ? null : Number(value));

/** The chart of one trade, with the RR tool tied to its stop loss, take profit and RR fields. */
export default function ChartPanel({ trade, changes }: { trade: TradeDetail; changes: Changes }) {
  const queue = useSaveQueue();
  const candles = useTradeCandles(trade);
  // Off each time a trade opens; the tool is drawn only when you ask for it.
  const [showRr, setShowRr] = useState(false);
  const { data } = candles;

  const stop = numberOf(trade, changes, "stop_loss").value;
  const target = numberOf(trade, changes, "take_profit").value;
  const ratio = numberOf(trade, changes, "expected_rr");
  const input = useMemo<LevelInput>(
    () => ({
      direction: trade.direction,
      entry: Number(trade.open_price),
      stop: toNumber(stop),
      target: toNumber(target),
      rr: toNumber(ratio.value),
    }),
    [trade.direction, trade.open_price, stop, target, ratio.value],
  );
  const levels = useMemo(() => resolveLevels(input), [input]);

  if (candles.isPending) {
    return <Skeleton role="status" aria-label="Loading chart" className="h-96" />;
  }
  if (candles.isError || !data) {
    const unavailable = candles.error instanceof ApiError && candles.error.status === 502;
    return (
      <LoadError
        message={unavailable ? "The price source isn't answering." : "Couldn't load the chart."}
        onRetry={() => void candles.refetch()}
      />
    );
  }
  if (!data.supported) {
    return (
      <Empty>
        <p className="font-medium">No chart data for this instrument</p>
        {data.reason && <p className="text-muted-foreground text-sm">{data.reason}</p>}
      </Empty>
    );
  }
  if (candles.candles.length === 0) {
    return (
      <Empty>
        <p className="font-medium">No candles for this period</p>
        <p className="text-muted-foreground text-sm">
          The price source had no trades here. Try another timeframe.
        </p>
      </Empty>
    );
  }

  const spotForPerp = data.market_type === "spot" && trade.instrument.contract_type !== "spot";
  return (
    <section aria-label="Chart" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          {data.source} {data.product_id} ({data.market_type})
          {spotForPerp && ". Spot prices, so fills may sit off the candle"}
        </p>
        <div className="flex items-center gap-2">
          <Toggle
            variant="outline"
            size="sm"
            pressed={showRr}
            onPressedChange={setShowRr}
            aria-label="RR tool"
          >
            {showRr && <Check aria-hidden />}
            RR tool
          </Toggle>
          <ToggleGroup
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="Timeframe"
            value={[candles.interval]}
            onValueChange={([next]) => {
              if (INTERVALS.includes(next as Interval)) candles.chooseInterval(next as Interval);
            }}
          >
            {INTERVALS.map((interval) => (
              <ToggleGroupItem
                key={interval}
                value={interval}
                disabled={!data.available_intervals.includes(interval)}
              >
                {LABELS[interval]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
      <div className={`h-96 ${candles.switching ? "opacity-60" : ""}`}>
        <TradeChart
          candles={candles.candles}
          interval={data.interval}
          axisDecimals={data.price_decimals ?? trade.price_decimals}
          fills={trade.fills}
          openedAt={trade.opened_at}
          closedAt={trade.closed_at}
          levels={showRr ? levels : null}
          size={Number(trade.size)}
          priceDecimals={trade.price_decimals}
          ratioIsManual={ratio.source === "manual"}
          frameKey={trade.id}
          canLoadMore={candles.canLoadMore}
          onNeedMore={(direction) => void candles.loadMore(direction)}
          onCommit={(edit) => queue.edit(targetOf(trade), edit)}
        />
      </div>
      {showRr && levels === null && (
        <p className="text-muted-foreground text-xs">{missingHint(input)}</p>
      )}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-48 flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-center">
      {children}
    </div>
  );
}
