import { expect, test } from "vitest";
import type { TradeDetail } from "@/client/types.gen";
import { candleFor, groupFills, markerOf } from "@/features/chart/fillMarkers";

type Fill = TradeDetail["fills"][number];

const at = (time: string) => Date.parse(`2026-01-05T${time}Z`) / 1000;
const MINUTE = 60;

function fill(id: string, time: string, side: Fill["side"]): Fill {
  return {
    id,
    external_id: id,
    executed_at: `2026-01-05T${time}Z`,
    side,
    quantity: "1",
    fill_quantity: "1",
    price: "100",
    fee: null,
    kind: "trade",
    role: side === "buy" ? "open" : "close",
  } as Fill;
}

const CANDLES = [at("14:00:00"), at("14:01:00"), at("14:02:00"), at("14:05:00")];

test.each([
  ["inside a candle", "14:01:30", at("14:01:00")],
  ["on a candle's first second", "14:02:00", at("14:02:00")],
  ["on a candle's last second", "14:01:59", at("14:01:00")],
  ["in a gap, goes on the candle before", "14:04:10", at("14:02:00")],
  ["after the last candle", "15:30:00", at("14:05:00")],
  ["before the first candle", "13:59:59", null],
])("a fill %s", (_case, time, expected) => {
  expect(candleFor(`2026-01-05T${time}Z`, CANDLES, MINUTE)).toBe(expected);
});

test("no candles means nowhere to put a fill", () => {
  expect(candleFor("2026-01-05T14:00:00Z", [], MINUTE)).toBeNull();
});

test("fills of a side in one candle make one group, in time order", () => {
  const groups = groupFills(
    [
      fill("c", "14:02:20", "sell"),
      fill("a", "14:00:10", "buy"),
      fill("b", "14:00:40", "buy"),
      fill("d", "14:00:50", "sell"),
      fill("e", "13:00:00", "buy"),
    ],
    CANDLES,
    MINUTE,
  );

  expect(groups.map((group) => [group.time, group.side, group.fills.map((f) => f.id)])).toEqual([
    [at("14:00:00"), "buy", ["a", "b"]],
    [at("14:00:00"), "sell", ["d"]],
    [at("14:02:00"), "sell", ["c"]],
  ]);
});

test.each([
  ["one buy", [fill("a", "14:00:10", "buy")], "belowBar", "arrowUp", ""],
  ["one sell", [fill("a", "14:00:10", "sell")], "aboveBar", "arrowDown", ""],
  [
    "three buys",
    [fill("a", "14:00:10", "buy"), fill("b", "14:00:20", "buy"), fill("c", "14:00:30", "buy")],
    "belowBar",
    "arrowUp",
    "×3",
  ],
] as const)("%s", (_case, fills, position, shape, text) => {
  const [group] = groupFills(fills, CANDLES, MINUTE);
  expect(group && markerOf(group)).toMatchObject({ time: at("14:00:00"), position, shape, text });
});
