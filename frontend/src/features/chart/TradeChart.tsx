import {
  CandlestickSeries,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LogicalRange,
  type MouseEventParams,
  type TickMarkType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TradeDetail } from "@/client/types.gen";
import { Private } from "@/components/Private";
import {
  CANDLE_DOWN,
  CANDLE_OUTLINE,
  CANDLE_UP,
  type ChartColors,
  readColors,
} from "@/features/chart/colors";
import {
  candleFor,
  type FillGroup,
  groupFills,
  groupsAt,
  markerOf,
} from "@/features/chart/fillMarkers";
import {
  EDGE_TRIGGER,
  framedRange,
  INTERVAL_SECONDS,
  type Interval,
} from "@/features/chart/interval";
import type { Drag, RrLevels } from "@/features/chart/levels";
import { attachCursorTools, MeasurePrimitive } from "@/features/chart/measureTool";
import { attachRrDrag, RrPrimitive } from "@/features/chart/rrTool";
import type { Direction } from "@/features/chart/useTradeCandles";
import { useMasked } from "@/lib/mask";
import { formatDecimal, formatPrice } from "@/lib/money";
import { formatChartTimeET, formatDateTimeET, formatTickET, type TickKind } from "@/lib/time";

export type ChartCandle = {
  /** Candle start, in Unix seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

export type TradeChartProps = {
  candles: readonly ChartCandle[];
  interval: Interval;
  /** Decimals of the price axis. */
  axisDecimals: number;
  fills: TradeDetail["fills"];
  openedAt: string;
  closedAt: string | null;
  /** The RR tool, or null while there are too few values to draw it. */
  levels: RrLevels | null;
  size: number;
  /** Decimals dragged prices are rounded to. */
  priceDecimals: number;
  /** Whether the expected RR is your own number, which a drag may contradict. */
  ratioIsManual: boolean;
  /** Changes whenever the chart should frame the trade again, such as a different trade. */
  frameKey: string;
  /** Whether more candles exist in a direction, and the ask for them when panning gets close. */
  canLoadMore: (direction: Direction) => boolean;
  onNeedMore: (direction: Direction) => void;
  onCommit: (changes: Drag["changes"]) => void;
};

type Handles = {
  chart: IChartApi;
  series: ISeriesApi<"Candlestick">;
  markers: ISeriesMarkersPluginApi<Time>;
  tool: RrPrimitive;
  measure: MeasurePrimitive;
  cursor: ReturnType<typeof attachCursorTools>;
  colors: ChartColors;
};

type Tip = { x: number; y: number; groups: FillGroup[] };

const TICK_KINDS: TickKind[] = ["year", "month", "day", "time", "seconds"];

/** The chart for one trade. Everything about the chart library stays in this folder. */
export function TradeChart(props: TradeChartProps) {
  const {
    candles,
    interval,
    axisDecimals,
    fills,
    openedAt,
    closedAt,
    levels,
    size,
    priceDecimals,
    frameKey,
  } = props;
  const masked = useMasked();
  const container = useRef<HTMLDivElement>(null);
  const handles = useRef<Handles | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  // What the chart's own callbacks should see, without recreating the chart.
  const latest = useRef(props);
  latest.current = props;
  const groups = useRef<FillGroup[]>([]);
  const shownFor = useRef<string | null>(null);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const colors = readColors(element);
    const chart = createChart(element, {
      autoSize: true,
      layout: {
        background: { color: colors.background },
        textColor: colors.text,
        fontFamily: "system-ui, sans-serif",
      },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderColor: colors.grid },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: CANDLE_UP,
      downColor: CANDLE_DOWN,
      borderUpColor: CANDLE_OUTLINE,
      borderDownColor: CANDLE_OUTLINE,
      wickUpColor: CANDLE_OUTLINE,
      wickDownColor: CANDLE_OUTLINE,
      borderVisible: true,
    });
    const tool = new RrPrimitive(colors);
    series.attachPrimitive(tool);
    const markers = createSeriesMarkers(series, []);
    const measure = new MeasurePrimitive(colors);
    series.attachPrimitive(measure);
    // Before the RR drag, so Shift and a click on the stop or target measures instead.
    const cursor = attachCursorTools({ chart, series, tool: measure });
    handles.current = { chart, series, markers, tool, measure, cursor, colors };

    const detachDrag = attachRrDrag({
      chart,
      series,
      tool,
      context: () => ({
        decimals: latest.current.priceDecimals,
        ratioIsManual: latest.current.ratioIsManual,
      }),
      onCommit: (changes) => latest.current.onCommit(changes),
    });

    // Close to the oldest candle loaded: ask for earlier ones.
    const onRange = (range: LogicalRange | null) => {
      if (!range) return;
      const info = series.barsInLogicalRange(range);
      if (!info) return;
      const { canLoadMore, onNeedMore } = latest.current;
      // Close to the oldest or the newest candle loaded: ask for the next set.
      if (info.barsBefore < EDGE_TRIGGER && canLoadMore("older")) onNeedMore("older");
      if (info.barsAfter < EDGE_TRIGGER && canLoadMore("newer")) onNeedMore("newer");
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    const onMove = (param: MouseEventParams<Time>) => {
      if (param.time === undefined || !param.point) return setTip(null);
      const found = groupsAt(groups.current, param.time as number);
      setTip(found.length > 0 ? { x: param.point.x, y: param.point.y, groups: found } : null);
    };
    chart.subscribeCrosshairMove(onMove);

    return () => {
      cursor.detach();
      detachDrag();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
      handles.current = null;
      shownFor.current = null;
    };
  }, []);

  const times = useMemo(() => candles.map((candle) => candle.time), [candles]);
  const daily = interval === "1d";

  // Axis labels in ET, and the price precision.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    h.chart.applyOptions({
      localization: {
        timeFormatter: (time: Time) => formatChartTimeET(time as number, { daily }),
      },
      timeScale: {
        tickMarkFormatter: (time: Time, kind: TickMarkType) =>
          formatTickET(time as number, TICK_KINDS[kind] ?? "time", { daily }),
      },
    });
  }, [daily]);

  useEffect(() => {
    handles.current?.series.applyOptions({
      priceFormat: { type: "price", precision: axisDecimals, minMove: 10 ** -axisDecimals },
    });
  }, [axisDecimals]);

  useEffect(() => {
    handles.current?.measure.setDecimals(priceDecimals);
  }, [priceDecimals]);

  // A measurement belongs to the candles it was made on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new trade or timeframe clears it
  useEffect(() => {
    handles.current?.cursor.clear();
  }, [frameKey, interval]);

  // New candles. A refresh or earlier candles keep the view where it was; a different trade or
  // timeframe frames the trade, or stays put when what was on screen is still in the data.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new candles reset the data
  useEffect(() => {
    const h = handles.current;
    if (!h || candles.length === 0) return;
    const scale = h.chart.timeScale();
    const before = scale.getVisibleRange() as { from: number; to: number } | null;
    h.series.setData(candles.map((c) => ({ ...c, time: c.time as UTCTimestamp })));
    const key = `${frameKey}:${interval}`;
    const first = times[0] as number;
    const last = times.at(-1) as number;
    const same = shownFor.current === key;
    const sameTrade = shownFor.current?.startsWith(`${frameKey}:`);
    shownFor.current = key;
    const keep = before && (same || (sameTrade && before.from >= first && before.to <= last));
    if (keep) {
      scale.setVisibleRange({ from: before.from as UTCTimestamp, to: before.to as UTCTimestamp });
      return;
    }
    const { from, to } = framedRange(openedAt, closedAt, new Date(), interval);
    scale.setVisibleRange({
      from: Math.max(from, first) as UTCTimestamp,
      to: Math.min(to, last + INTERVAL_SECONDS[interval] * 5) as UTCTimestamp,
    });
  }, [candles]);

  // One arrow per candle and side, at the candle the fill's time falls in.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    groups.current = groupFills(fills, times, INTERVAL_SECONDS[interval]);
    h.markers.setMarkers(
      groups.current.map((group) => {
        const marker = markerOf(group);
        return {
          time: marker.time as UTCTimestamp,
          position: marker.position,
          shape: marker.shape,
          color: marker.side === "buy" ? h.colors.up : h.colors.down,
          text: marker.text,
          size: 1.4,
        };
      }),
    );
  }, [fills, times, interval]);

  // The RR tool, between the candles of the open and the close.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    const first = times[0];
    const last = times.at(-1);
    if (first === undefined || last === undefined) {
      return h.tool.setState({ levels: null, span: null, size, decimals: priceDecimals, masked });
    }
    const seconds = INTERVAL_SECONDS[interval];
    const from = candleFor(openedAt, times, seconds) ?? first;
    const to = closedAt ? (candleFor(closedAt, times, seconds) ?? last) : last;
    h.tool.setState({
      levels,
      span: { from, to: Math.max(from, to) },
      size,
      decimals: priceDecimals,
      masked,
    });
  }, [levels, times, interval, openedAt, closedAt, size, priceDecimals, masked]);

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="h-full w-full" />
      {tip && <FillTip tip={tip} decimals={priceDecimals} />}
    </div>
  );
}

function FillTip({ tip, decimals }: { tip: Tip; decimals: number }) {
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 rounded-md border bg-popover p-2 text-popover-foreground text-xs shadow-md"
      style={{ left: tip.x + 14, top: Math.max(tip.y - 10, 0) }}
    >
      {tip.groups.flatMap((group) =>
        group.fills.map((fill) => (
          <p key={fill.id} className="flex gap-2 whitespace-nowrap tabular-nums">
            <span className="font-medium">{fill.side === "buy" ? "Buy" : "Sell"}</span>
            <span>
              <Private>{formatDecimal(fill.quantity)}</Private>
            </span>
            <span>@ {formatPrice(fill.price, decimals)}</span>
            <span className="text-muted-foreground">{formatDateTimeET(fill.executed_at)} ET</span>
          </p>
        )),
      )}
    </div>
  );
}
