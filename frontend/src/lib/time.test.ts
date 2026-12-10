import { expect, test } from "vitest";
import { formatDateTimeET } from "@/lib/time";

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
