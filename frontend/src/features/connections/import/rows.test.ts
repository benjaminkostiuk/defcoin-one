import { describe, expect, test } from "vitest";
import type { ParsedItem } from "@/client/types.gen";
import { fill, item, parsed } from "@/features/connections/import/fixtures";
import {
  CONFLICT_MESSAGE,
  type ImportFile,
  isTicked,
  mergeRows,
} from "@/features/connections/import/rows";

const readFile = (id: number, ...items: ParsedItem[]): ImportFile => ({
  id,
  file: new File([], `${id}.csv`),
  state: "read",
  result: parsed(items),
});

const summary = (files: ImportFile[]) =>
  mergeRows(files).map((row) => [row.status, row.fill !== null, isTicked(row, new Map())]);

describe("one file", () => {
  test.each([
    ["new", fill("a"), true, true],
    ["changed", fill("a"), true, false],
    ["duplicate", fill("a"), true, false],
    ["skipped", "status: only confirmed rows are imported", false, false],
    ["invalid", "qty: Must be greater than zero", false, false],
  ] as const)("a %s row", (status, value, selectable, ticked) => {
    expect(summary([readFile(0, item(2, status, value))])).toEqual([[status, selectable, ticked]]);
  });
});

describe("across files (I-9)", () => {
  test.each([
    [
      "the same fill again is a duplicate",
      fill("a"),
      [
        ["new", true, true],
        ["duplicate", true, false],
      ],
    ],
    [
      "trailing zeros are not a difference",
      fill("a", { quantity: "0.01", price: "50100.5" }),
      [
        ["new", true, true],
        ["duplicate", true, false],
      ],
    ],
    [
      "another price blocks both",
      fill("a", { price: "1" }),
      [
        ["invalid", false, false],
        ["invalid", false, false],
      ],
    ],
    [
      "another time blocks both",
      fill("a", { executed_at: "2026-01-05T15:10:01Z" }),
      [
        ["invalid", false, false],
        ["invalid", false, false],
      ],
    ],
  ])("%s", (_case, second, expected) => {
    const files = [readFile(0, item(2, "new", fill("a"))), readFile(1, item(2, "new", second))];
    expect(summary(files)).toEqual(expected);
  });

  test("says why a disagreement can't be ticked, and removing a file settles it", () => {
    const files = [
      readFile(0, item(2, "new", fill("a"))),
      readFile(1, item(2, "new", fill("a", { side: "sell" }))),
    ];

    expect(mergeRows(files).map((row) => row.message)).toEqual([
      CONFLICT_MESSAGE,
      CONFLICT_MESSAGE,
    ]);
    expect(summary(files.slice(1))).toEqual([["new", true, true]]);
  });

  test("files not read yet add no rows", () => {
    const file = new File([], "a.csv");
    expect(mergeRows([{ id: 0, file, state: "reading" }])).toEqual([]);
  });
});

test("your choice wins over the default", () => {
  const rows = mergeRows([readFile(0, item(2, "new", fill("a")), item(3, "changed", fill("b")))]);
  const choices = new Map([
    ["0:2", false],
    ["0:3", true],
  ]);

  expect(rows.map((row) => isTicked(row, choices))).toEqual([false, true]);
});
