import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { readTradeCandlesOptions } from "@/client/@tanstack/react-query.gen";
import type { CandleResponse, TradeDetail } from "@/client/types.gen";
import {
  INTERVAL_SECONDS,
  INTERVALS,
  type Interval,
  initialInterval,
  loadRange,
  MORE_CANDLES,
  tradeSpan,
} from "@/features/chart/interval";
import type { ChartCandle } from "@/features/chart/TradeChart";

/** Open trades get fresh candles about as often as the server refreshes them. */
const LIVE_REFRESH = 30_000;
/** Panning stops loading in one direction after this many requests, about 3,000 candles. */
const MAX_MORE_REQUESTS = 10;

export type Direction = "older" | "newer";

type More = {
  key: string;
  older: CandleResponse[];
  newer: CandleResponse[];
  requests: Record<Direction, number>;
  done: Record<Direction, boolean>;
};
const NONE: More = {
  key: "",
  older: [],
  newer: [],
  requests: { older: 0, newer: 0 },
  done: { older: false, newer: false },
};

const toChart = (c: CandleResponse): ChartCandle => ({
  time: Date.parse(c.time) / 1000,
  open: Number(c.open),
  high: Number(c.high),
  low: Number(c.low),
  close: Number(c.close),
});

/**
 * Candles for a trade: the timeframe it opens on, the ones you pick, and the candles before and
 * after them on demand as you pan.
 */
export function useTradeCandles(trade: TradeDetail) {
  const queryClient = useQueryClient();
  // Fixed when the drawer opens, so the opening timeframe doesn't change under you.
  const [now] = useState(() => new Date());
  const [chosen, setChosen] = useState<Interval | null>(null);
  const opening = initialInterval(tradeSpan(trade.opened_at, trade.closed_at, now), INTERVALS);
  const interval = chosen ?? opening ?? "5m";

  const query = useQuery({
    ...readTradeCandlesOptions({
      path: { trade_id: trade.id },
      query: { interval, ...loadRange(trade.opened_at, trade.closed_at, now, interval) },
    }),
    placeholderData: keepPreviousData,
    refetchInterval: trade.status === "open" ? LIVE_REFRESH : false,
  });
  const data = query.data;

  // The opening timeframe may be one the market doesn't have.
  const available = data?.available_intervals;
  const unavailable = !query.isPlaceholderData && available && !available.includes(interval);
  useEffect(() => {
    if (!unavailable || !available) return;
    const span = tradeSpan(trade.opened_at, trade.closed_at, now);
    setChosen(initialInterval(span, available));
  }, [unavailable, available, trade.opened_at, trade.closed_at, now]);

  const key = `${trade.id}:${data?.interval}`;
  const [more, setMore] = useState<More>(NONE);
  const [loading, setLoading] = useState(false);
  const here = more.key === key ? more : NONE;
  const supported = data?.supported === true;

  const candles = useMemo<ChartCandle[]>(() => {
    if (!data) return [];
    const byTime = new Map<number, ChartCandle>();
    for (const candle of [...here.older, ...data.candles, ...here.newer].map(toChart)) {
      byTime.set(candle.time, candle);
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }, [data, here.older, here.newer]);

  const loadMore = useCallback(
    async (direction: Direction) => {
      const first = candles[0];
      const last = candles.at(-1);
      if (!data || !supported || loading || here.done[direction] || !first || !last) return;
      const step = INTERVAL_SECONDS[data.interval] * 1000;
      let from: number;
      let to: number;
      if (direction === "older") {
        to = first.time * 1000;
        from = to - MORE_CANDLES * step;
      } else {
        // Nothing exists after the present, and `from` is included in what comes back.
        from = last.time * 1000 + step;
        to = Math.min(from + MORE_CANDLES * step, Date.now() + step);
      }
      const finish = (extra: CandleResponse[], done: boolean) =>
        setMore((previous) => {
          const base = previous.key === key ? previous : { ...NONE, key };
          const requests = { ...base.requests, [direction]: base.requests[direction] + 1 };
          return {
            ...base,
            older: direction === "older" ? [...extra, ...base.older] : base.older,
            newer: direction === "newer" ? [...base.newer, ...extra] : base.newer,
            requests,
            done: {
              ...base.done,
              [direction]: done || requests[direction] >= MAX_MORE_REQUESTS,
            },
          };
        });
      if (to <= from) return finish([], true);
      setLoading(true);
      try {
        const result = await queryClient.fetchQuery(
          readTradeCandlesOptions({
            path: { trade_id: trade.id },
            query: {
              interval: data.interval,
              from: new Date(from).toISOString(),
              to: new Date(to).toISOString(),
            },
          }),
        );
        finish(result.candles, result.candles.length === 0);
      } catch {
        // No more is as good as an error here: the chart works with what it has.
        finish([], true);
      } finally {
        setLoading(false);
      }
    },
    [candles, data, supported, loading, here.done, queryClient, trade.id, key],
  );

  return {
    /** The timeframe asked for, which leads `data.interval` while a switch loads. */
    interval,
    chooseInterval: setChosen,
    data,
    candles,
    isPending: query.isPending,
    isError: query.isError,
    error: query.error,
    switching: query.isPlaceholderData,
    refetch: query.refetch,
    canLoadMore: (direction: Direction) => supported && !here.done[direction] && !loading,
    loadMore,
  };
}
