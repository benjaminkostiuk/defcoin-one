import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test } from "vitest";
import type { CalendarDay, TradeDetail } from "@/client/types.gen";
import { formatUnit, type Unit } from "@/features/calendar/units";
import { MASK, MASK_KEY } from "@/lib/mask";
import { trade } from "@/test/fixtures";
import { renderApp } from "@/test/renderApp";
import { fakeBackend, server } from "@/test/server";

const ID = "3f2b8c1e-5a4d-4f6b-9c7e-1d2a3b4c5d6e";

const ROW = trade(ID, {
  size: "0.25",
  gross_pnl: "13.75",
  fees: "1.35",
  funding: "0.65",
  initial_risk: "20",
  net_pnl: "12.4",
});

const DETAIL: TradeDetail = {
  ...ROW,
  open_value: "500",
  margin_used: null,
  equity_at_open: null,
  take_profit_from_rr: null,
  journal: {
    version: 0,
    updated_at: null,
    strategy: null,
    mistakes: null,
    went_well: null,
    notes_md: null,
    stop_loss: null,
    take_profit: null,
    net_pnl: null,
    pnl_pct: null,
    return_on_margin_pct: null,
    return_on_equity_pct: null,
    r_multiple: null,
    expected_rr: null,
    force_breakeven: false,
  },
  fills: [
    {
      id: "f1",
      external_id: "e1",
      executed_at: "2026-05-04T17:00:00Z",
      side: "buy",
      role: "open",
      kind: "trade",
      price: "50000",
      quantity: "0.25",
      fill_quantity: "0.75",
      fee: "0.85",
    },
  ],
  cash_events: [],
  images: [],
};

const DAY: CalendarDay = {
  date: "2026-01-05",
  trades: 1,
  net_pnl: "12.4",
  r: "1.2",
  wins: 1,
  losses: 0,
  breakevens: 0,
  missing_r: 0,
  net_pnl_outcome: "win",
  r_outcome: "win",
};

const SUMMARY = {
  count: 1,
  net_pnl: "12.4",
  wins: 1,
  losses: 0,
  breakevens: 0,
  win_rate_pct: "100",
  total_r: "1.2",
  missing_r: 0,
};

/** One closed trade, on one day. */
function fakeData() {
  fakeBackend(true);
  server.use(
    http.get("*/api/v1/trades", ({ request }) => {
      const status = new URL(request.url).searchParams.get("status");
      const items = status === "open" ? [] : [ROW];
      return HttpResponse.json({ items, total: items.length, page: 1, page_size: 50 });
    }),
    // Before the address of one trade, which would otherwise match these two.
    http.get("*/api/v1/trades/unrealized", () => HttpResponse.json({ items: [] })),
    http.get("*/api/v1/trades/summary", () => HttpResponse.json(SUMMARY)),
    http.get("*/api/v1/trades/:id", () => HttpResponse.json(DETAIL)),
    http.get("*/api/v1/calendar", () =>
      HttpResponse.json({
        months: [{ month: "2026-01", totals: { ...SUMMARY, trades: 1, r: "1.2" }, days: [DAY] }],
      }),
    ),
  );
}

/** Everything a person or a screen reader is told. */
const words = (element: HTMLElement) =>
  [
    element.textContent,
    ...[...element.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label")),
  ].join(" ");

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("the button", () => {
  test("masks and unmasks, and the choice is remembered", async () => {
    fakeData();
    renderApp("/trades");
    const table = await screen.findByRole("table", { name: "Past trades" });
    expect(table.textContent).toContain("+$12.40");

    fireEvent.click(screen.getByRole("button", { name: "Mask" }));

    expect(table.textContent).not.toContain("+$12.40");
    expect(table.textContent).toContain(MASK);
    expect(localStorage.getItem(MASK_KEY)).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Unmask" }));

    expect(table.textContent).toContain("+$12.40");
    expect(localStorage.getItem(MASK_KEY)).toBe("false");
  });
});

const VIEWS = [
  {
    view: "list",
    path: "/trades",
    find: () => screen.findByRole("table", { name: "Past trades" }),
    ready: "+$12.40",
    hidden: ["+$12.40", "+$13.75", "$1.35", "$0.65", "$20.00", "0.25"],
    kept: ["+1.20R", "+2.48%", "50,100.3", "51,340.5"],
  },
  {
    view: "totals",
    path: "/trades",
    find: () => screen.findByLabelText("Totals"),
    ready: "100.00%",
    hidden: ["+$12.40"],
    kept: ["100.00%", "+1.20R", "1 win"],
  },
  {
    view: "calendar",
    path: "/trades?view=calendar&from_month=2026-01&to_month=2026-01",
    find: () => screen.findByRole("region", { name: "January 2026" }),
    ready: "1 trade",
    hidden: ["+$12"],
    kept: ["1 trade"],
  },
  {
    view: "drawer",
    path: `/trades?trade=${ID}`,
    find: () => screen.findByRole("dialog", { name: "BTC" }),
    ready: "Fills (1)",
    hidden: ["+$12.40", "+$13.75", "$1.35", "$0.65", "$20.00", "$0.85", "0.25", "0.75"],
    kept: ["+1.20R", "+2.48%", "50,000.0"],
  },
];

describe.each(VIEWS)("the $view", ({ path, find, ready, hidden, kept }) => {
  test.each([true, false])("with masking %s", async (masked) => {
    localStorage.setItem(MASK_KEY, String(masked));
    fakeData();
    renderApp(path);

    // Waited for apart: the drawer's first load is slow on a busy machine, then its trade arrives.
    const element = await find();
    await waitFor(() =>
      expect(element.textContent).toContain(ready === "+$12.40" && masked ? MASK : ready),
    );

    const text = words(element);
    for (const amount of hidden) expect(text.includes(amount)).toBe(!masked);
    for (const value of kept) expect(text).toContain(value);
    expect(text.includes(MASK)).toBe(masked);
  });
});

describe("a masked net PnL", () => {
  test("has no editor in the table", async () => {
    localStorage.setItem(MASK_KEY, "true");
    fakeData();
    renderApp("/trades");
    const table = within(await screen.findByRole("table", { name: "Past trades" }));

    expect(table.queryByRole("button", { name: "Edit Net PnL" })).toBeNull();
    expect(table.getByRole("button", { name: "Edit R" })).toBeTruthy();
  });

  test("stays hidden when its field in the drawer is focused", async () => {
    localStorage.setItem(MASK_KEY, "true");
    fakeData();
    renderApp(`/trades?trade=${ID}`);
    const dialog = within(await screen.findByRole("dialog", { name: "BTC" }));
    const field = await dialog.findByLabelText<HTMLInputElement>("Net PnL");

    fireEvent.focus(field);

    expect(field.value).toBe(MASK);
    expect(field.readOnly).toBe(true);
  });
});

test.each<[string | null, Unit, string]>([
  ["12.4", "usd", MASK],
  ["1.2", "r", "+1.20R"],
  [null, "usd", "—"],
])("a calendar total of %s in %s reads %s when masked", (value, unit, expected) => {
  expect(formatUnit(value, unit, { masked: true })).toBe(expected);
});
