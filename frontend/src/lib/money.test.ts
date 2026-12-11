import { expect, test } from "vitest";
import {
  formatDecimal,
  formatMoney,
  formatPercent,
  formatPrice,
  formatR,
  formatRatio,
  formatShortR,
  formatWholeMoney,
} from "@/lib/money";

test.each([
  ["50100.500000000000", "50,100.5"],
  ["0", "0"],
  ["-1234.5", "-1,234.5"],
  ["0.000000000000000001", "0.000000000000000001"],
  ["12345678901234567890.123456789012345678", "12,345,678,901,234,567,890.123456789012345678"],
])("%s becomes %s", (value, expected) => {
  expect(formatDecimal(value)).toBe(expected);
});

test.each([
  ["money", formatMoney, "1234.567", "$1,234.57"],
  ["money paid", formatMoney, "-3.2", "-$3.20"],
  ["money below a cent", formatMoney, "-0.001", "$0.00"],
  ["money past a float", formatMoney, "9007199254740993.015", "$9,007,199,254,740,993.02"],
  ["percent gained", formatPercent, "1.005", "+1.01%"],
  ["percent lost", formatPercent, "-12.3456", "-12.35%"],
  ["no percent", formatPercent, "0", "0.00%"],
  ["R gained", formatR, "1.2", "+1.20R"],
  ["R lost", formatR, "-0.8", "-0.80R"],
  ["a ratio", formatRatio, "2", "2.00"],
])("%s", (_case, format, value, expected) => {
  expect(format(value)).toBe(expected);
});

test.each([
  ["10.19304751", "+$10.19"],
  ["-8.1", "-$8.10"],
  ["0", "$0.00"],
])("a result of %s reads %s", (value, expected) => {
  expect(formatMoney(value, { signed: true })).toBe(expected);
});

test.each([
  ["50123.456789012345678", 1, "50,123.5"],
  ["50000", 2, "50,000.00"],
  ["0.000012345", 8, "0.00001235"],
  ["104.6", 0, "105"],
])("the price %s at %i places is %s", (value, decimals, expected) => {
  expect(formatPrice(value, decimals)).toBe(expected);
});

test.each([
  ["12.4", "+$12"],
  ["12.5", "+$13"],
  ["-8.1", "-$8"],
  ["-8.5", "-$9"],
  ["1234.99", "+$1,235"],
  // A result that rounds to nothing has no sign.
  ["0.3", "$0"],
  ["-0.3", "$0"],
  ["0", "$0"],
  ["9007199254740993.4", "+$9,007,199,254,740,993"],
])("a day of %s reads %s in whole dollars", (value, expected) => {
  expect(formatWholeMoney(value, { signed: true })).toBe(expected);
});

test("whole dollars unsigned drop a gain's plus", () => {
  expect(formatWholeMoney("1234.4")).toBe("$1,234");
});

test.each([
  ["1.2", "+1.2R"],
  ["1.25", "+1.3R"],
  ["-0.84", "-0.8R"],
  ["1", "+1.0R"],
  // A result that rounds to nothing has no sign.
  ["0.03", "0.0R"],
  ["-0.04", "0.0R"],
  ["0", "0.0R"],
  ["12345.678", "+12,345.7R"],
])("%s R reads %s to one place", (value, expected) => {
  expect(formatShortR(value)).toBe(expected);
});
