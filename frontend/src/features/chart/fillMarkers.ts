import type { TradeDetail } from "@/client/types.gen";

type Fill = TradeDetail["fills"][number];

/** All the fills of one side that land on the same candle. */
export type FillGroup = {
  /** The candle's start, in Unix seconds. */
  time: number;
  side: Fill["side"];
  fills: Fill[];
};

/**
 * The candle a fill belongs to: the one it falls inside. Intervals with no trades have no
 * candle, so a fill there goes on the latest candle before it. Before the first candle, nowhere.
 * `candleTimes` is ascending.
 */
export function candleFor(
  executedAt: string,
  candleTimes: readonly number[],
  intervalSeconds: number,
): number | null {
  const seconds = Date.parse(executedAt) / 1000;
  const start = Math.floor(seconds / intervalSeconds) * intervalSeconds;
  let low = 0;
  let high = candleTimes.length - 1;
  let found: number | null = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const time = candleTimes[middle] as number;
    if (time <= start) {
      found = time;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/** One group per candle and side, oldest first. Fills that fall before the chart are left out. */
export function groupFills(
  fills: readonly Fill[],
  candleTimes: readonly number[],
  intervalSeconds: number,
): FillGroup[] {
  const groups = new Map<string, FillGroup>();
  for (const fill of fills) {
    const time = candleFor(fill.executed_at, candleTimes, intervalSeconds);
    if (time === null) continue;
    const key = `${time}:${fill.side}`;
    const group = groups.get(key);
    if (group) group.fills.push(fill);
    else groups.set(key, { time, side: fill.side, fills: [fill] });
  }
  return [...groups.values()].sort((a, b) => a.time - b.time || a.side.localeCompare(b.side));
}

/** What the chart draws for a group. Colors are left to the chart. */
export function markerOf(group: FillGroup) {
  const buy = group.side === "buy";
  return {
    time: group.time,
    position: buy ? ("belowBar" as const) : ("aboveBar" as const),
    shape: buy ? ("arrowUp" as const) : ("arrowDown" as const),
    side: group.side,
    text: group.fills.length > 1 ? `×${group.fills.length}` : "",
  };
}

/** The groups under a chart time, for the hover tooltip. */
export const groupsAt = (groups: readonly FillGroup[], time: number) =>
  groups.filter((group) => group.time === time);
