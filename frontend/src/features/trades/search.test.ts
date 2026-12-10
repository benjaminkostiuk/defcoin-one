import { expect, test } from "vitest";
import { openQuery, pastQuery, tradesSearch } from "@/features/trades/search";

const ID = "3f2b8c1e-5a4d-4f6b-9c7e-1d2a3b4c5d6e";

test("an empty address means the newest closed first, 50 to a page", () => {
  const search = tradesSearch.parse({});

  expect(pastQuery(search)).toMatchObject({
    status: "closed",
    sort: "closed_at",
    order: "desc",
    page: 1,
    page_size: 50,
  });
  expect(openQuery(search)).toEqual({
    status: "open",
    sort: "opened_at",
    order: "desc",
    page_size: 500,
  });
});

test.each([
  ["instrument_id", ID],
  ["connection_id", ID],
  ["direction", "short"],
  ["outcome", "breakeven"],
  ["strategy", "Breakout"],
  ["from_date", "2026-05-04"],
  ["sort", "net_pnl"],
  ["order", "asc"],
  ["page", 3],
  ["page_size", 100],
])("%s=%s reaches the past trades query", (name, value) => {
  const query = pastQuery(tradesSearch.parse({ [name]: value }));

  expect(query).toHaveProperty(name, value);
});

test.each([
  ["instrument_id", "BTC"],
  ["direction", "up"],
  ["outcome", "draw"],
  ["strategy", ""],
  ["strategy", 7],
  ["from_date", "2026-02-30"],
  ["to_date", "yesterday"],
  ["sort", "notes_md"],
  ["page", 0],
  ["page", "two"],
  ["page_size", 33],
  ["view", "grid"],
])("a mistyped %s=%j is ignored", (name, value) => {
  const search = tradesSearch.parse({ [name]: value });

  expect(Object.values(search).filter((kept) => kept !== undefined)).toEqual([]);
});

test.each([
  [{ date_field: "opened" }, undefined],
  [{ date_field: "opened", to_date: "2026-05-04" }, "opened"],
])("which date is sent only with a date: %j", (address, expected) => {
  expect(pastQuery(tradesSearch.parse(address)).date_field).toBe(expected);
});

test("filters leave the open trades alone", () => {
  const search = tradesSearch.parse({ outcome: "win", direction: "long", sort: "net_pnl" });

  expect(openQuery(search)).not.toHaveProperty("outcome");
  expect(openQuery(search)).toMatchObject({ sort: "opened_at" });
});
