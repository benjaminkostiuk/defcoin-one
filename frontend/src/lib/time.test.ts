import { expect, test } from "vitest";
import {
  dateToDay,
  dayToDate,
  formatAxisDay,
  formatChartTimeET,
  formatClockET,
  formatDateTimeET,
  formatDay,
  formatDuration,
  formatTickET,
  formatTradeTimeET,
  lastDays,
  monthOf,
  todayET,
  weekOf,
} from "@/lib/time";

test.each([
  ["a Sunday", "2026-12-13", "2026-12-13", "2026-12-19"],
  ["a Saturday", "2026-12-19", "2026-12-13", "2026-12-19"],
  ["across months", "2026-12-01", "2026-11-29", "2026-12-05"],
  ["across years", "2027-01-01", "2026-12-27", "2027-01-02"],
  ["the week clocks go forward", "2026-03-10", "2026-03-08", "2026-03-14"],
])("the week of %s runs Sunday to Saturday", (_case, day, from, to) => {
  expect(weekOf(day)).toEqual({ from, to });
});

test.each([
  [7, "2026-12-14", "2026-12-08"],
  [30, "2026-12-14", "2026-11-15"],
  [90, "2026-12-14", "2026-09-16"],
  [7, "2027-01-03", "2026-12-28"],
  [7, "2026-03-10", "2026-03-04"],
])("the last %i days up to %s include that day", (count, to, from) => {
  expect(lastDays(to, count)).toEqual({ from, to });
});

test.each([
  ["31 days", "2026-12-14", "2026-12-01", "2026-12-31"],
  ["February", "2026-02-28", "2026-02-01", "2026-02-28"],
  ["a leap February", "2028-02-01", "2028-02-01", "2028-02-29"],
])("the month of a day: %s", (_case, day, from, to) => {
  expect(monthOf(day)).toEqual({ from, to });
});

test.each([
  ["winter", "2026-01-05T15:10:00.250000Z", "2026-01-05 10:10:00"],
  ["summer", "2026-07-05T15:10:00Z", "2026-07-05 11:10:00"],
  ["before clocks go forward", "2026-03-08T06:59:59Z", "2026-03-08 01:59:59"],
  ["after clocks go forward", "2026-03-08T07:00:00Z", "2026-03-08 03:00:00"],
  ["before clocks go back", "2026-11-01T05:59:59Z", "2026-11-01 01:59:59"],
  ["after clocks go back", "2026-11-01T06:00:00Z", "2026-11-01 01:00:00"],
  ["midnight", "2026-01-06T05:00:00Z", "2026-01-06 00:00:00"],
  ["the previous day in ET", "2026-01-06T04:59:59Z", "2026-01-05 23:59:59"],
])("%s is shown in New York time", (_case, timestamp, expected) => {
  expect(formatDateTimeET(timestamp)).toBe(expected);
});

test.each([
  ["numeric", "2026-05-04T18:30:45Z", "2026-05-04 14:30"],
  ["weekday", "2026-05-04T18:30:45Z", "Mon, May 4 2026, 14:30"],
  // Tuesday in UTC, still Monday in New York.
  ["weekday", "2026-05-05T03:59:00Z", "Mon, May 4 2026, 23:59"],
  ["weekday", "2026-11-01T06:00:00Z", "Sun, Nov 1 2026, 01:00"],
  ["weekday-12h", "2026-05-04T18:30:45Z", "Mon, May 4 2026, 2:30 PM"],
  ["weekday-12h", "2026-05-04T04:00:00Z", "Mon, May 4 2026, 12:00 AM"],
  ["weekday-12h", "2026-05-04T15:59:00Z", "Mon, May 4 2026, 11:59 AM"],
  ["weekday-12h", "2026-05-04T16:00:00Z", "Mon, May 4 2026, 12:00 PM"],
  ["weekday-12h", "2026-05-05T03:59:00Z", "Mon, May 4 2026, 11:59 PM"],
] as const)("the %s style shows %s as %s", (style, timestamp, expected) => {
  expect(formatTradeTimeET(timestamp, style)).toBe(expected);
});

test("today is the New York day", () => {
  expect(todayET(new Date("2026-05-05T03:59:00Z"))).toBe("2026-05-04");
});

test.each(["2026-01-01", "2026-03-08", "2026-11-01", "2028-02-29", "2026-12-31"])(
  "the calendar day %s survives the date picker",
  (day) => {
    expect(dateToDay(dayToDate(day))).toBe(day);
  },
);

test.each([
  ["numeric", "2026-05-04"],
  ["weekday", "Mon, May 4 2026"],
  ["weekday-12h", "Mon, May 4 2026"],
] as const)("a day in the %s style", (style, expected) => {
  expect(formatDay("2026-05-04", style)).toBe(expected);
});

test.each([
  ["2026-12-23", false, "Dec 23"],
  ["2026-12-23", true, "Dec 23, 2026"],
  // Neither the first of a month nor a daylight saving day moves.
  ["2026-03-08", false, "Mar 8"],
  ["2027-01-01", true, "Jan 1, 2027"],
])("the axis label of %s (year: %s)", (day, year, expected) => {
  expect(formatAxisDay(day, { year })).toBe(expected);
});

test.each([
  [0, "0s"],
  [42, "42s"],
  [312, "5m 12s"],
  [3_600, "1h"],
  [8_130, "2h 15m"],
  [93_784, "1d 2h"],
  [86_460, "1d"],
])("%i seconds lasts %s", (seconds, expected) => {
  expect(formatDuration(seconds)).toBe(expected);
});

const seconds = (timestamp: string) => Date.parse(timestamp) / 1000;

test.each([
  ["time", "2026-05-04T18:30:45Z", "time", "14:30"],
  ["seconds", "2026-05-04T18:30:45Z", "seconds", "14:30:45"],
  ["day, in ET not UTC", "2026-05-05T03:00:00Z", "day", "May 4"],
  ["month", "2026-05-04T18:30:45Z", "month", "May"],
  ["year", "2026-05-04T18:30:45Z", "year", "2026"],
  ["time just after clocks go back", "2026-11-01T06:00:00Z", "time", "01:00"],
  [
    "time an hour earlier is the same label, an hour apart",
    "2026-11-01T05:00:00Z",
    "time",
    "01:00",
  ],
] as const)("a chart tick for %s", (_case, timestamp, kind, expected) => {
  expect(formatTickET(seconds(timestamp), kind)).toBe(expected);
});

test.each([
  ["day, daily candles read in UTC", "2026-05-05T00:00:00Z", "day", "May 5"],
  ["month, daily candles read in UTC", "2026-06-01T00:00:00Z", "month", "Jun"],
] as const)("a daily chart tick for %s", (_case, timestamp, kind, expected) => {
  expect(formatTickET(seconds(timestamp), kind, { daily: true })).toBe(expected);
  // The same moment in ET is the evening before.
  expect(formatTickET(seconds(timestamp), kind)).not.toBe(expected);
});

test.each([
  ["a candle in ET", "2026-05-04T18:30:00Z", false, "2026-05-04 14:30"],
  // Midnight UTC is the evening before in ET, but the daily candle belongs to its UTC day.
  ["a daily candle by its UTC day", "2026-05-04T00:00:00Z", true, "Mon, May 4 2026"],
  [
    "the same time, not daily, is the evening before",
    "2026-05-04T00:00:00Z",
    false,
    "2026-05-03 20:00",
  ],
] as const)("the crosshair time of %s", (_case, timestamp, daily, expected) => {
  expect(formatChartTimeET(seconds(timestamp), { daily })).toBe(expected);
});

test.each([
  ["earlier today", "2026-05-04T18:30:45Z", "14:30"],
  // Already Tuesday in UTC, but the same ET day as now.
  ["late in the ET day", "2026-05-05T03:59:00Z", "23:59"],
  ["yesterday", "2026-05-03T18:30:00Z", "2026-05-03 14:30"],
])("the clock time of %s", (_case, timestamp, expected) => {
  expect(formatClockET(timestamp, new Date("2026-05-05T03:59:30Z"))).toBe(expected);
});
