import { expect, test } from "vitest";
import {
  framedRange,
  type Interval,
  initialInterval,
  loadRange,
  tradeSpan,
} from "@/features/chart/interval";

const ALL: Interval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
const MINUTE = 60;
const HOUR = 3_600;
const DAY = 86_400;

test.each([
  ["16 minutes", 16 * MINUTE, ALL, "1m"],
  ["a minute and a half", 90, ALL, "1m"],
  ["exactly 150 one-minute candles", 150 * MINUTE, ALL, "1m"],
  ["just over 150 one-minute candles", 151 * MINUTE, ALL, "5m"],
  ["5 hours", 5 * HOUR, ALL, "5m"],
  ["a day", DAY, ALL, "15m"],
  ["3 days", 3 * DAY, ALL, "1h"],
  ["3 weeks", 21 * DAY, ALL, "4h"],
  ["a year", 365 * DAY, ALL, "1d"],
  ["16 minutes without 1m data", 16 * MINUTE, ["5m", "15m", "1h"], "5m"],
  ["longer than anything available allows", 365 * DAY, ["5m", "1h"], "1h"],
  ["nothing available", HOUR, [], null],
] as const)("%s opens on %s", (_case, span, available, expected) => {
  expect(initialInterval(span, available)).toBe(expected);
});

test.each([
  ["a closed trade", "2026-01-05T14:00:00Z", "2026-01-05T14:16:00Z", 16 * MINUTE],
  ["an open one counts to now", "2026-01-05T14:00:00Z", null, 2 * HOUR],
  ["an instant trade is a minute", "2026-01-05T14:00:00Z", "2026-01-05T14:00:00Z", MINUTE],
  ["an open one in the future is a minute", "2026-01-05T17:00:00Z", null, MINUTE],
])("the span of %s", (_case, openedAt, closedAt, expected) => {
  expect(tradeSpan(openedAt, closedAt, new Date("2026-01-05T16:00:00Z"))).toBe(expected);
});

test.each([
  // A quarter pad makes the window 1.5 hours; opened out to twice that, 3 hours, it is 1 hour
  // either side of the trade.
  [
    "a long trade shows twice its padded window",
    "2026-01-05T14:00:00Z",
    "2026-01-05T15:00:00Z",
    "1m",
    3600,
  ],
  // A 2 minute trade pads 5 candles (5 minutes): a 12 minute window, opened out to 24.
  [
    "a short trade shows twice its padded window",
    "2026-01-05T14:00:00Z",
    "2026-01-05T14:02:00Z",
    "1m",
    660,
  ],
] as const)("%s", (_case, openedAt, closedAt, interval, pad) => {
  const range = framedRange(openedAt, closedAt, new Date(), interval);
  expect(range.from).toBe(Date.parse(openedAt) / 1000 - pad);
  expect(range.to).toBe(Date.parse(closedAt) / 1000 + pad);
});

const NOW = new Date("2026-06-01T12:00:00Z");

test.each([
  [
    "a closed trade gets the same either side",
    "2026-01-05T14:00:00Z",
    "2026-01-05T14:16:00Z",
    "1m",
    "2026-01-05T11:30:00.000Z",
    "2026-01-05T16:46:00.000Z",
  ],
  [
    "bigger candles, a longer wait either side",
    "2026-01-05T14:00:00Z",
    "2026-01-05T19:00:00Z",
    "5m",
    "2026-01-05T01:30:00.000Z",
    "2026-01-06T07:30:00.000Z",
  ],
  [
    "a recent trade has nothing after now",
    "2026-06-01T11:00:00Z",
    "2026-06-01T11:30:00Z",
    "1m",
    "2026-06-01T08:30:00.000Z",
    "2026-06-01T12:01:00.000Z",
  ],
  [
    "an open trade follows the present",
    "2026-06-01T11:00:00Z",
    null,
    "1m",
    "2026-06-01T08:30:00.000Z",
    undefined,
  ],
  [
    "a very long trade gets less context to fit one request",
    "2022-01-01T00:00:00Z",
    "2025-07-24T00:00:00Z",
    "1d",
    "2021-11-12T00:00:00.000Z",
    "2025-09-12T00:00:00.000Z",
  ],
] as const)("%s", (_case, openedAt, closedAt, interval, from, to) => {
  expect(loadRange(openedAt, closedAt, NOW, interval)).toEqual({ from, to });
});
