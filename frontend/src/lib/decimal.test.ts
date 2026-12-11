import { describe, expect, test } from "vitest";
import { parseDecimal, sameNumber } from "@/lib/decimal";

describe("typed numbers", () => {
  test.each([
    ["59,500", "59500"],
    [" 12.340 ", "12.34"],
    ["-0.5", "-0.5"],
    ["−2", "-2"],
    ["+.5", "0.5"],
    ["007", "7"],
    ["-0.0", "0"],
    ["0.000000000000000001", "0.000000000000000001"],
    ["123456789012345678.9", "123456789012345678.9"],
    ["", ""],
  ])("%j is %j", (typed, value) => {
    expect(parseDecimal(typed)).toBe(value);
  });

  test.each(["abc", "1e5", "1.2.3", "$5", ".", "-"])("%j is refused", (typed) => {
    expect(parseDecimal(typed)).toBeNull();
  });

  test.each([
    ["1.50", "1.5", true],
    [null, "", true],
    [null, "0", false],
    ["0.1", "0.10000000000000001", false],
  ])("%j and %j equal: %s", (a, b, same) => {
    expect(sameNumber(a, b)).toBe(same);
  });
});
