import type { CandleSeries } from "@/client/types.gen";

export type Interval = CandleSeries["interval"];

export const INTERVALS: readonly Interval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];

export const INTERVAL_SECONDS: Record<Interval, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3_600,
  "4h": 14_400,
  "1d": 86_400,
};

/** The most candles the whole trade should take up when the chart first opens. */
export const MAX_TRADE_CANDLES = 150;

/** What a request for more candles asks for, and how close to the edge panning triggers it. */
export const MORE_CANDLES = 300;
export const EDGE_TRIGGER = 50;

/** Seconds from open to close, or to now while the trade is open. At least one minute. */
export function tradeSpan(openedAt: string, closedAt: string | null, now: Date): number {
  const end = closedAt ? Date.parse(closedAt) : now.getTime();
  return Math.max(60, (end - Date.parse(openedAt)) / 1000);
}

/**
 * The smallest timeframe that shows the whole trade in about 150 candles, so a 16 minute trade
 * opens on 1m and a multi-week one on 1d. Only timeframes with data are considered.
 */
export function initialInterval(span: number, available: readonly Interval[]): Interval | null {
  const usable = INTERVALS.filter((interval) => available.includes(interval));
  const fits = usable.find((interval) => span / INTERVAL_SECONDS[interval] <= MAX_TRADE_CANDLES);
  return fits ?? usable.at(-1) ?? null;
}

/** How much wider than the trade-with-padding the chart first opens: 2 is zoomed out by half. */
export const ZOOM_OUT = 2;

/** The time range to show first, in Unix seconds: the trade, centred, with generous room. */
export function framedRange(
  openedAt: string,
  closedAt: string | null,
  now: Date,
  interval: Interval,
): { from: number; to: number } {
  const from = Date.parse(openedAt) / 1000;
  const to = (closedAt ? Date.parse(closedAt) : now.getTime()) / 1000;
  const pad = Math.max((to - from) * 0.25, INTERVAL_SECONDS[interval] * 5);
  // The window around the trade and its padding is widened about the same centre.
  const room = ((to - from + 2 * pad) * ZOOM_OUT - (to - from)) / 2;
  return { from: from - room, to: to + room };
}

/** Candles asked for on each side of the trade, so the chart has as much before as after. */
export const CONTEXT_CANDLES = 150;

/** The most candles one request may hold (the server's limit is 1,500). */
const MAX_REQUEST_CANDLES = 1_400;

/**
 * The candles to ask for: the same number before the open as after the close. A trade too
 * recent to have that many after it simply gets fewer, since there is nothing later than now,
 * and an open trade has no end so it follows the present.
 */
export function loadRange(
  openedAt: string,
  closedAt: string | null,
  now: Date,
  interval: Interval,
): { from: string; to: string | undefined } {
  const step = INTERVAL_SECONDS[interval] * 1000;
  const opened = Date.parse(openedAt);
  const ended = closedAt ? Date.parse(closedAt) : now.getTime();
  // A very long trade leaves less room for context so the request still fits.
  const room = Math.floor((MAX_REQUEST_CANDLES - (ended - opened) / step) / 2);
  const pad = Math.max(0, Math.min(CONTEXT_CANDLES, room)) * step;
  return {
    from: new Date(opened - pad).toISOString(),
    to: closedAt ? new Date(Math.min(ended + pad, now.getTime() + step)).toISOString() : undefined,
  };
}
