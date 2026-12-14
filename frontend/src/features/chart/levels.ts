// The RR tool's four values: entry, stop loss, take profit and expected RR. Any three give the
// fourth. These numbers are for drawing only; what is saved goes to the server as a string.

import { MASK } from "@/lib/mask";

export type Direction = "long" | "short";
export type Handle = "stop" | "target";

export type LevelInput = {
  direction: Direction;
  entry: number;
  stop: number | null;
  target: number | null;
  /** Expected RR, from you or calculated by the server. */
  rr: number | null;
};

export type RrLevels = {
  direction: Direction;
  entry: number;
  stop: number;
  target: number;
  rr: number;
  /** Worked out from the other values, not entered: drawn dashed as an estimate. */
  stopDerived: boolean;
  targetDerived: boolean;
};

const sign = (direction: Direction) => (direction === "long" ? 1 : -1);

/** A stop must lose, and a target must win. One on the wrong side cannot measure anything. */
const stopValid = (direction: Direction, entry: number, stop: number) =>
  sign(direction) * (entry - stop) > 0;
const targetValid = (direction: Direction, entry: number, target: number) =>
  sign(direction) * (target - entry) > 0;

/** The tool to draw, or null while fewer than three of the four values are known. */
export function resolveLevels(input: LevelInput): RrLevels | null {
  const { direction, entry } = input;
  const stop = input.stop !== null && stopValid(direction, entry, input.stop) ? input.stop : null;
  const target =
    input.target !== null && targetValid(direction, entry, input.target) ? input.target : null;
  const rr = input.rr !== null && input.rr > 0 ? input.rr : null;
  const s = sign(direction);

  if (stop !== null && target !== null) {
    const ratio = Math.abs(target - entry) / Math.abs(entry - stop);
    return { direction, entry, stop, target, rr: ratio, stopDerived: false, targetDerived: false };
  }
  if (stop !== null && rr !== null) {
    const derived = entry + s * rr * Math.abs(entry - stop);
    return { direction, entry, stop, target: derived, rr, stopDerived: false, targetDerived: true };
  }
  if (target !== null && rr !== null) {
    const derived = entry - (s * Math.abs(target - entry)) / rr;
    return { direction, entry, stop: derived, target, rr, stopDerived: true, targetDerived: false };
  }
  return null;
}

/** What to tell the user while the tool can't be drawn. */
export function missingHint(input: LevelInput): string {
  const known = [input.stop, input.target, input.rr].filter((value) => value !== null).length;
  return known === 0
    ? "Set a stop loss and a take profit, or one of them and an expected RR, to draw the RR tool."
    : "One more value (stop loss, take profit or expected RR) draws the RR tool.";
}

/** The smallest price step for a number of decimals. */
export const tickOf = (decimals: number) => 10 ** -decimals;

export function roundPrice(price: number, decimals: number): number {
  return Number(price.toFixed(decimals));
}

/** A price as the API takes it: fixed decimals, no exponent. */
export const priceString = (price: number, decimals: number) => price.toFixed(decimals);

/** Keeps a dragged level on its own side of the entry, at least one price step away. */
export function clampHandle(levels: RrLevels, handle: Handle, price: number, decimals: number) {
  const s = sign(levels.direction);
  const tick = tickOf(decimals);
  const rounded = roundPrice(price, decimals);
  // The stop sits on the losing side, the target on the winning one.
  const side = handle === "stop" ? -s : s;
  const limit = roundPrice(levels.entry + side * tick, decimals);
  return side > 0 ? Math.max(rounded, limit) : Math.min(rounded, limit);
}

export type Drag = {
  levels: RrLevels;
  /** What to save on release. `expected_rr: null` clears your own ratio. */
  changes: { stop_loss?: string; take_profit?: string; expected_rr?: null };
};

/**
 * The tool and the edit after a handle is moved to `price`. The entry never moves.
 *
 * - A level that was calculated from the ratio follows the other one, so the ratio holds.
 * - Once both levels are real, your own ratio would contradict them, so it is cleared.
 */
export function dragHandle(
  levels: RrLevels,
  handle: Handle,
  price: number,
  decimals: number,
  ratioIsManual: boolean,
): Drag {
  const s = sign(levels.direction);
  const moved = clampHandle(levels, handle, price, decimals);

  if (handle === "stop") {
    const next: RrLevels = { ...levels, stop: moved, stopDerived: false };
    const risk = Math.abs(levels.entry - moved);
    if (levels.targetDerived) {
      next.target = roundPrice(levels.entry + s * levels.rr * risk, decimals);
    } else {
      next.rr = Math.abs(levels.target - levels.entry) / risk;
    }
    return {
      levels: next,
      changes: {
        stop_loss: priceString(moved, decimals),
        ...(!levels.targetDerived && ratioIsManual && { expected_rr: null }),
      },
    };
  }

  const next: RrLevels = { ...levels, target: moved, targetDerived: false };
  const reward = Math.abs(moved - levels.entry);
  if (levels.stopDerived) {
    next.stop = roundPrice(levels.entry - (s * reward) / levels.rr, decimals);
  } else {
    next.rr = reward / Math.abs(levels.entry - levels.stop);
  }
  return {
    levels: next,
    changes: {
      take_profit: priceString(moved, decimals),
      ...(!levels.stopDerived && ratioIsManual && { expected_rr: null }),
    },
  };
}

export type LevelLabel = { price: string; distance: string; amount: string };

/** The numbers shown beside a level: price, distance from entry in percent, and dollars. */
export function labelLevel(
  levels: RrLevels,
  handle: Handle,
  size: number,
  decimals: number,
  masked = false,
): LevelLabel {
  const price = levels[handle];
  const gap = price - levels.entry;
  const percent = (gap / levels.entry) * 100;
  const money = Math.abs(gap) * size;
  return {
    price: price.toFixed(decimals),
    distance: `${percent >= 0 ? "+" : "−"}${Math.abs(percent).toFixed(2)}%`,
    // The distance is a share of the price; the amount would give the size away.
    amount: masked ? MASK : `${handle === "stop" ? "−" : "+"}$${money.toFixed(2)}`,
  };
}

/**
 * Vertical positions for labels that must not overlap: each keeps its place unless it would sit
 * closer than `gap` to the one above, which pushes it down. Returned in the order given.
 */
export function spreadLabels(ys: readonly number[], gap: number): number[] {
  const order = ys.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y);
  const placed: number[] = [];
  let previous = Number.NEGATIVE_INFINITY;
  for (const item of order) {
    const y = Math.max(item.y, previous + gap);
    placed[item.index] = y;
    previous = y;
  }
  return placed;
}
