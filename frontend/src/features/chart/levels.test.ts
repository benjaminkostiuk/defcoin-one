import { expect, test } from "vitest";
import {
  clampHandle,
  dragHandle,
  type LevelInput,
  labelLevel,
  priceString,
  resolveLevels,
  spreadLabels,
} from "@/features/chart/levels";

const long = (stop: number | null, target: number | null, rr: number | null): LevelInput => ({
  direction: "long",
  entry: 100,
  stop,
  target,
  rr,
});
const short = (stop: number | null, target: number | null, rr: number | null): LevelInput => ({
  direction: "short",
  entry: 100,
  stop,
  target,
  rr,
});

test.each([
  ["long, stop and target", long(95, 110, null), { stop: 95, target: 110, rr: 2 }],
  ["short, stop and target", short(105, 90, null), { stop: 105, target: 90, rr: 2 }],
  ["stop and target beat a stale ratio", long(95, 110, 5), { stop: 95, target: 110, rr: 2 }],
  ["long, stop and ratio", long(95, null, 3), { stop: 95, target: 115, rr: 3 }],
  ["short, stop and ratio", short(104, null, 1.5), { stop: 104, target: 94, rr: 1.5 }],
  ["long, target and ratio", long(null, 110, 2), { stop: 95, target: 110, rr: 2 }],
  ["short, target and ratio", short(null, 90, 4), { stop: 102.5, target: 90, rr: 4 }],
])("%s", (_case, input, expected) => {
  expect(resolveLevels(input)).toMatchObject(expected);
});

test.each([
  ["both given", long(95, 110, 2), false, false],
  ["a ratio gives the target", long(95, null, 2), false, true],
  ["a ratio gives the stop", long(null, 110, 2), true, false],
])("which values are estimates: %s", (_case, input, stopDerived, targetDerived) => {
  expect(resolveLevels(input)).toMatchObject({ stopDerived, targetDerived });
});

test.each([
  ["nothing", long(null, null, null)],
  ["only a stop", long(95, null, null)],
  ["only a target", long(null, 110, null)],
  ["only a ratio", long(null, null, 2)],
  ["a stop on the winning side, with a ratio", long(105, null, 2)],
  ["a target on the losing side, with a ratio", long(null, 90, 2)],
  ["a stop at the entry", long(100, 110, null)],
  ["a short stop below the entry", short(95, 90, null)],
  ["a ratio of zero", long(95, null, 0)],
])("%s is not enough to draw", (_case, input) => {
  expect(resolveLevels(input)).toBeNull();
});

test.each([
  ["a long stop", "long", "stop", 101, 99.99],
  ["a long stop far below", "long", "stop", 80, 80],
  ["a long target below entry", "long", "target", 99, 100.01],
  ["a short stop", "short", "stop", 99, 100.01],
  ["a short target above entry", "short", "target", 101, 99.99],
  ["rounds to the price step", "long", "target", 110.004, 110],
] as const)(
  "dragging %s to the wrong side is held a step from the entry",
  (_c, side, handle, price, expected) => {
    const levels = resolveLevels(side === "long" ? long(95, 110, null) : short(105, 90, null));
    expect(levels && clampHandle(levels, handle, price, 2)).toBe(expected);
  },
);

test.each([
  [
    "stop, with a real target: the ratio follows, and your ratio is cleared",
    long(95, 110, 2),
    "stop",
    90,
    true,
    { stop_loss: "90.00", expected_rr: null },
    { stop: 90, target: 110, rr: 1 },
  ],
  [
    "stop, with a real target and a calculated ratio: nothing to clear",
    long(95, 110, 2),
    "stop",
    90,
    false,
    { stop_loss: "90.00" },
    { stop: 90, target: 110, rr: 1 },
  ],
  [
    "stop, with the target from your ratio: the target follows",
    long(95, null, 2),
    "stop",
    90,
    true,
    { stop_loss: "90.00" },
    { stop: 90, target: 120, rr: 2, targetDerived: true },
  ],
  [
    "target, with a real stop: your ratio is cleared",
    long(95, null, 2),
    "target",
    120,
    true,
    { take_profit: "120.00", expected_rr: null },
    { stop: 95, target: 120, rr: 4, targetDerived: false },
  ],
  [
    "target, with the stop from your ratio: the stop follows",
    long(null, 110, 2),
    "target",
    120,
    true,
    { take_profit: "120.00" },
    { stop: 90, target: 120, rr: 2, stopDerived: true },
  ],
  [
    "stop, when it was calculated: now yours, and the ratio changes",
    long(null, 110, 2),
    "stop",
    96,
    true,
    { stop_loss: "96.00", expected_rr: null },
    { stop: 96, target: 110, rr: 2.5, stopDerived: false },
  ],
  [
    "a short's target",
    short(105, 90, null),
    "target",
    85,
    false,
    { take_profit: "85.00" },
    { stop: 105, target: 85, rr: 3 },
  ],
] as const)("dragging the %s", (_case, input, handle, price, manual, changes, expected) => {
  const levels = resolveLevels(input);
  if (!levels) throw new Error("expected levels");
  const drag = dragHandle(levels, handle, price, 2, manual);
  expect(drag.changes).toEqual(changes);
  expect(drag.levels).toMatchObject(expected);
  // The entry is never touched.
  expect(drag.levels.entry).toBe(100);
});

test.each([
  [95, 2, "95.00"],
  [0.00001234, 8, "0.00001234"],
  [1234.5, 0, "1235"],
])("price %s with %s decimals is sent as %s", (price, decimals, expected) => {
  expect(priceString(price, decimals)).toBe(expected);
});

test.each([
  ["stop", "−5.00%", "−$50.00", "95.00"],
  ["target", "+10.00%", "+$100.00", "110.00"],
] as const)("the %s label", (handle, distance, amount, price) => {
  const levels = resolveLevels(long(95, 110, null));
  expect(levels && labelLevel(levels, handle, 10, 2)).toEqual({ price, distance, amount });
});

test("a masked label keeps the price and the distance, not the amount", () => {
  const levels = resolveLevels(long(95, 110, null));
  expect(levels && labelLevel(levels, "target", 10, 2, true)).toEqual({
    price: "110.00",
    distance: "+10.00%",
    amount: "****",
  });
});

test.each([
  ["far apart stay put", [100, 200, 300], 20, [100, 200, 300]],
  ["close ones are pushed down", [100, 105, 110], 20, [100, 120, 140]],
  ["the order given is kept", [300, 100, 110], 20, [300, 100, 120]],
  ["none", [], 20, []],
])("labels %s", (_case, ys, gap, expected) => {
  expect(spreadLabels(ys, gap)).toEqual(expected);
});
