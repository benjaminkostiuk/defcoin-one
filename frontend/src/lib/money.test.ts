import { expect, test } from "vitest";
import { formatDecimal } from "@/lib/money";

test.each([
  ["50100.500000000000", "50,100.5"],
  ["0", "0"],
  ["-1234.5", "-1,234.5"],
  ["0.000000000000000001", "0.000000000000000001"],
  ["12345678901234567890.123456789012345678", "12,345,678,901,234,567,890.123456789012345678"],
])("%s becomes %s", (value, expected) => {
  expect(formatDecimal(value)).toBe(expected);
});
