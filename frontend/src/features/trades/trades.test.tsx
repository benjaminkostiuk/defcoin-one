import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { TradeRow, TradeSummary, UnrealizedPnl } from "@/client/types.gen";
import { BTC, trade } from "@/test/fixtures";
import { renderApp } from "@/test/renderApp";
import { apiError, fakeBackend, server } from "@/test/server";

const WIN = trade("win");
const LOSS = trade("loss", {
  direction: "short",
  net_pnl: "-8.1",
  r_multiple: "-0.8",
  pnl_pct: "-1.6",
  outcome: "loss",
});
const FLAT = trade("flat", { net_pnl: "0.3", r_multiple: "0.03", outcome: "breakeven" });
const OPEN = trade("open", {
  status: "open",
  close_reason: null,
  closed_at: null,
  duration_seconds: null,
  close_price: null,
  net_pnl: null,
  gross_pnl: null,
  pnl_pct: null,
  r_multiple: null,
  outcome: null,
});

const SUMMARY: TradeSummary = {
  count: 3,
  net_pnl: "4.6",
  wins: 1,
  losses: 1,
  breakevens: 1,
  win_rate_pct: "50",
  total_r: "0.43",
  missing_r: 2,
};

/** Stand-in for the trade endpoints. Records what was asked for. */
function fakeTrades({
  past = [WIN, LOSS, FLAT],
  open = [OPEN],
  total = past.length,
}: {
  past?: TradeRow[];
  open?: TradeRow[];
  total?: number;
} = {}) {
  fakeBackend(true);
  const asked = { past: [] as string[], open: [] as string[], summary: [] as string[] };
  server.use(
    http.get("*/api/v1/trades", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const status = query.get("status") === "open" ? "open" : "past";
      asked[status].push(query.toString());
      const items = status === "open" ? open : past;
      return HttpResponse.json({
        items,
        total: status === "open" ? open.length : total,
        page: Number(query.get("page") ?? 1),
        page_size: Number(query.get("page_size")),
      });
    }),
    http.get("*/api/v1/trades/summary", ({ request }) => {
      asked.summary.push(new URL(request.url).searchParams.toString());
      return HttpResponse.json(SUMMARY);
    }),
  );
  return asked;
}

const table = (name: "Open trades" | "Past trades") => screen.findByRole("table", { name });

const priced = (values: Partial<UnrealizedPnl> = {}): UnrealizedPnl => ({
  trade_id: OPEN.id,
  quantity: "0.5",
  price: "50500",
  price_time: "2026-05-04T18:30:00Z",
  unrealized_pnl: "12.4",
  supported: true,
  reason: null,
  source: "Coinbase",
  product_id: "BIP-20DEC30-CDE",
  market_type: "perp",
  match_source: "auto",
  ...values,
});

const rows = async (name: "Open trades" | "Past trades") =>
  within(await table(name))
    .getAllByRole("row")
    .slice(1);

const headers = async (name: "Open trades" | "Past trades") =>
  within(await table(name))
    .getAllByRole("columnheader")
    .map((header) => header.textContent);

async function choose(select: string, name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: select }));
  const option = await screen.findByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
}

const lastQuery = (queries: string[]) => Object.fromEntries(new URLSearchParams(queries.at(-1)));

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("tables", () => {
  test("show open and past trades with tags, rounded amounts and blanks", async () => {
    fakeTrades();

    renderApp("/trades");

    const [win, loss, flat] = await rows("Past trades");
    for (const text of ["BTC", "Long", "Win", "+$12.40", "+1.20R", "+2.48%", "1h 30m"]) {
      expect(win?.textContent).toContain(text);
    }
    expect(win?.textContent).toContain("2026-05-04 13:00");
    // The average entry at the price's precision, and an estimated take profit.
    expect(win?.textContent).toContain("50,100.3");
    expect(win?.textContent).toContain("Est.51,340.5");
    expect(loss?.textContent).toContain("Short");
    expect(loss?.textContent).toContain("-$8.10");
    expect(within(loss as HTMLElement).getByText("Loss")).toBeTruthy();
    expect(within(flat as HTMLElement).getByText("Break-even")).toBeTruthy();

    const [open] = await rows("Open trades");
    const columns = await headers("Open trades");
    const unrealized = within(open as HTMLElement).getAllByRole("cell")[
      columns.indexOf("Unrealized PnL")
    ];
    // Nothing has priced it: a dash, never zero.
    await waitFor(() => expect(unrealized?.textContent).toBe("—"));
    expect(columns).not.toContain("Net PnL");
  });

  test.each([
    ["perpetual_future", "Perpetual"],
    ["perpetual_rwa_future", "Perpetual"],
    ["spot", "Spot"],
    ["dated_future", "dated future"],
  ])("tag a %s instrument %s", async (contract_type, tag) => {
    const instrument = { ...WIN.instrument, contract_type };
    fakeTrades({ past: [trade("one", { instrument })], open: [] });

    renderApp("/trades");

    const [row] = await rows("Past trades");
    const [asset] = within(row as HTMLElement).getAllByRole("cell");
    expect(within(asset as HTMLElement).getByText(tag)).toBeTruthy();
    expect(asset?.textContent).not.toContain("perpetual");
  });

  const assetCell = async (base_asset: string, contract_type: string) => {
    const instrument = { ...WIN.instrument, base_asset, contract_type };
    fakeTrades({ past: [trade("one", { instrument })], open: [] });
    renderApp("/trades");
    const [row] = await rows("Past trades");
    return within(row as HTMLElement).getAllByRole("cell")[0] as HTMLElement;
  };

  test.each([
    ["BTC", "perpetual_future"],
    ["ETH", "spot"],
  ])("show the coin's logo beside %s %s", async (asset, contract_type) => {
    const cell = await assetCell(asset, contract_type);

    expect(cell.querySelector("img")?.getAttribute("src")).toBe(`/icons/${asset}.svg`);
  });

  test("give a real-world asset a letter, not the logo of a coin with its ticker", async () => {
    const cell = await assetCell("ANT", "perpetual_rwa_future");

    expect(cell.querySelector("img")).toBeNull();
    expect(cell.textContent).toBe("AANTPerpetual");
  });

  test("fall back to a letter when there is no logo", async () => {
    const cell = await assetCell("NEWCOIN", "perpetual_future");

    fireEvent.error(cell.querySelector("img") as HTMLImageElement);

    expect(cell.querySelector("img")).toBeNull();
    expect(cell.textContent).toBe("NNEWCOINPerpetual");
  });

  test("show totals for every matching trade", async () => {
    fakeTrades();

    renderApp("/trades");

    const totals = await screen.findByLabelText("Totals");
    for (const text of ["+$4.60", "50.00%", "+0.43R", "2 without R", "1 win", "1 loss"]) {
      expect(totals.textContent).toContain(text);
    }
  });

  test("ask the server to sort, and show which way", async () => {
    const asked = fakeTrades();
    const app = renderApp("/trades");
    const past = await table("Past trades");

    fireEvent.click(within(past).getByRole("button", { name: "Net PnL" }));
    await waitFor(() =>
      expect(lastQuery(asked.past)).toMatchObject({ sort: "net_pnl", order: "desc" }),
    );
    fireEvent.click(within(await table("Past trades")).getByRole("button", { name: "Net PnL" }));

    await waitFor(() =>
      expect(lastQuery(asked.past)).toMatchObject({ sort: "net_pnl", order: "asc" }),
    );
    expect(app.router.state.location.search).toMatchObject({ sort: "net_pnl", order: "asc" });
    const header = within(await table("Past trades")).getByRole("columnheader", {
      name: "Net PnL",
    });
    expect(header.getAttribute("aria-sort")).toBe("ascending");
    // The open table keeps its own order.
    expect(lastQuery(asked.open)).toMatchObject({ sort: "opened_at", order: "desc" });
  });

  test("don't offer to sort by words", async () => {
    fakeTrades();

    renderApp("/trades");

    const past = await table("Past trades");
    expect(within(past).queryByRole("button", { name: "Asset" })).toBeNull();
    expect(within(past).queryByRole("button", { name: "Strategy" })).toBeNull();
  });
});

describe("filters", () => {
  test("come from the address, reach the list and totals, and clear", async () => {
    const asked = fakeTrades();
    const app = renderApp(
      `/trades?outcome=win&direction=long&instrument_id=${BTC}&from_date=2026-05-01&page=2`,
    );
    await table("Past trades");

    const filters = {
      outcome: "win",
      direction: "long",
      instrument_id: BTC,
      from_date: "2026-05-01",
    };
    expect(lastQuery(asked.past)).toMatchObject(filters);
    expect(lastQuery(asked.summary)).toEqual(filters);
    expect(lastQuery(asked.open)).not.toHaveProperty("outcome");

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));

    await waitFor(() => expect(lastQuery(asked.summary)).toEqual({}));
    expect(app.router.state.location.search).toEqual({});
  });

  test("a chosen outcome starts again from the first page", async () => {
    const asked = fakeTrades({ total: 120 });
    renderApp("/trades?page=2");
    await table("Past trades");

    await choose("Outcome", "Loss");

    await waitFor(() =>
      expect(lastQuery(asked.past)).toMatchObject({ outcome: "loss", page: "1" }),
    );
  });

  test("picking days on the calendar sends them as written", async () => {
    const asked = fakeTrades();
    renderApp("/trades?from_date=2026-05-04&to_date=2026-05-04");
    await table("Past trades");

    const filters = screen.getByRole("group", { name: "Filter past trades" });
    fireEvent.click(within(filters).getByRole("button", { name: "2026-05-04" }));
    // Looked up after each step: the calendar redraws its days when the choice changes.
    const day = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
    await screen.findByRole("button", { name: /May 6th, 2026/ });
    day(/May 6th, 2026/);
    await waitFor(() => expect(lastQuery(asked.past)).toMatchObject({ from_date: "2026-05-06" }));
    expect(lastQuery(asked.past)).not.toHaveProperty("to_date");
    day(/May 8th, 2026/);

    await waitFor(() =>
      expect(lastQuery(asked.past)).toMatchObject({
        from_date: "2026-05-06",
        to_date: "2026-05-08",
      }),
    );
  });

  test.each([
    ["This week", "2026-04-26", "2026-05-02"],
    ["This month", "2026-05-01", "2026-05-31"],
    ["7d", "2026-04-25", "2026-05-01"],
    ["30d", "2026-04-02", "2026-05-01"],
    ["90d", "2026-02-01", "2026-05-01"],
  ])("%s picks those days in ET and shows their month", async (label, from_date, to_date) => {
    // Already Saturday, May 2 in UTC, still Friday, May 1 in New York.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-05-02T02:00:00Z") });
    try {
      const asked = fakeTrades();
      renderApp("/trades?from_date=2026-01-05&to_date=2026-01-06&page=2");
      await table("Past trades");
      const filters = screen.getByRole("group", { name: "Filter past trades" });
      fireEvent.click(within(filters).getByRole("button", { name: /2026-01-05/ }));

      fireEvent.click(await screen.findByRole("button", { name: label }));

      await waitFor(() =>
        expect(lastQuery(asked.past)).toMatchObject({ from_date, to_date, page: "1" }),
      );
      expect(screen.getByRole("button", { name: /May 1st, 2026/ })).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("matching nothing offers to clear them", async () => {
    fakeTrades({ past: [] });

    renderApp("/trades?outcome=win");

    expect(await screen.findByText("No trades match these filters.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Clear filters" })).toHaveLength(2);
  });
});

describe("pages", () => {
  test("move with Next and Previous", async () => {
    const asked = fakeTrades({ total: 120 });
    renderApp("/trades");
    expect(await screen.findByText("Rows 1–50 of 120")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText("Rows 51–100 of 120")).toBeTruthy();
    expect(lastQuery(asked.past)).toMatchObject({ page: "2", page_size: "50" });
  });

  test("past the end go back to the last one", async () => {
    fakeTrades({ total: 120 });

    const app = renderApp("/trades?page=9");

    await waitFor(() => expect(app.router.state.location.search).toEqual({ page: 3 }));
  });
});

describe("display choices", () => {
  test.each([
    ["Mon, May 4 2026, 14:30", "Mon, May 4 2026, 13:00", "weekday"],
    ["Mon, May 4 2026, 2:30 PM", "Mon, May 4 2026, 1:00 PM", "weekday-12h"],
  ])("the date format %s is applied and remembered", async (option, shown, stored) => {
    fakeTrades();
    renderApp("/trades");
    await table("Past trades");

    await choose("Date Format", option);

    await waitFor(async () => {
      const [win] = await rows("Past trades");
      expect(win?.textContent).toContain(shown);
    });
    expect(localStorage.getItem("trades.preferences")).toContain(`"dateStyle":"${stored}"`);
  });

  const openColumns = async (name: "open trades" | "past trades") => {
    fireEvent.click(screen.getByRole("button", { name: `Columns for ${name}` }));
    return screen.findByRole("list", { name: `Columns of ${name}` });
  };

  const reload = () => {
    cleanup();
    renderApp("/trades");
  };

  test("each table hides its own columns, and stays that way after a reload", async () => {
    fakeTrades();
    renderApp("/trades");
    expect(await headers("Past trades")).not.toContain("Return on margin");

    const list = await openColumns("past trades");
    fireEvent.click(within(list).getByRole("checkbox", { name: "Size" }));
    await waitFor(async () => expect(await headers("Past trades")).not.toContain("Size"));
    reload();

    expect(await headers("Past trades")).not.toContain("Size");
    expect(await headers("Open trades")).toContain("Size");
  });

  /** jsdom lays nothing out, and dragging needs to know where the rows are: 20px each. */
  function layOutLists() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const rows = this.parentElement?.children;
      const index = this.tagName === "LI" && rows ? [...rows].indexOf(this) : 0;
      const height = this.tagName === "UL" ? this.children.length * 20 : 20;
      const top = index * 20;
      const box = { x: 0, y: top, top, left: 0, width: 200, height, right: 200 };
      return { ...box, bottom: top + height, toJSON: () => box };
    });
  }

  // The drag library listens for the next event only after a tick.
  const tick = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

  test("dragging a name moves that column, and only in its own table", async () => {
    layOutLists();
    fakeTrades();
    renderApp("/trades");
    await table("Past trades");
    const list = await openColumns("past trades");
    // "Net PnL" is the fifth row and "Direction" the first.
    const name = within(list).getByText("Net PnL");
    const at = (clientY: number) => ({ button: 0, isPrimary: true, clientX: 10, clientY });

    fireEvent.pointerDown(name, at(90));
    fireEvent.pointerMove(document, at(60));
    await tick();
    fireEvent.pointerMove(document, at(10));
    await tick();
    fireEvent.pointerUp(document, at(10));

    await waitFor(async () =>
      expect((await headers("Past trades")).slice(0, 3)).toEqual(["Asset", "Net PnL", "Direction"]),
    );
    reload();
    expect((await headers("Past trades"))[1]).toBe("Net PnL");
    expect((await headers("Open trades"))[1]).toBe("Direction");
    // The cells moved with their header.
    const [win] = await rows("Past trades");
    expect(within(win as HTMLElement).getAllByRole("cell")[1]?.textContent).toBe("+$12.40");
  });

  test("the keyboard moves a column too, and reset puts it back", async () => {
    layOutLists();
    fakeTrades();
    renderApp("/trades");
    await table("Open trades");
    const list = await openColumns("open trades");
    const handle = within(list).getByRole("button", { name: "Move Direction" });
    const press = async (code: string) => {
      fireEvent.keyDown(handle, { code });
      await tick();
    };

    handle.focus();
    await press("Space");
    await press("ArrowDown");
    await press("Space");

    await waitFor(async () => expect((await headers("Open trades"))[2]).toBe("Direction"));

    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));

    await waitFor(async () => expect((await headers("Open trades"))[1]).toBe("Direction"));
  });

  test("Escape puts a carried column back without closing the list", async () => {
    layOutLists();
    fakeTrades();
    renderApp("/trades");
    await table("Open trades");
    const list = await openColumns("open trades");
    const handle = within(list).getByRole("button", { name: "Move Direction" });
    const press = async (code: string, key = code) => {
      fireEvent.keyDown(handle, { code, key });
      await tick();
    };

    handle.focus();
    await press("Space", " ");
    await press("ArrowDown");
    await press("Escape");

    expect(screen.getByRole("list", { name: "Columns of open trades" })).toBeTruthy();
    expect((await headers("Open trades"))[1]).toBe("Direction");
  });

  test("a saved order keeps working when columns are unknown or missing", async () => {
    const past = { order: ["gone", "r_multiple"], hidden: [] };
    localStorage.setItem("trades.preferences", JSON.stringify({ past }));
    fakeTrades();

    renderApp("/trades");

    const columns = await headers("Past trades");
    expect(columns.slice(0, 4)).toEqual(["Asset", "R", "Direction", "Outcome"]);
    expect(columns).toContain("Return on margin");
  });

  test.each([
    ["not JSON", "{"],
    ["something else", '{"past":5,"open":{"hidden":"all"},"dateStyle":"roman"}'],
  ])("stored choices that are %s give the defaults", async (_case, stored) => {
    localStorage.setItem("trades.preferences", stored);
    fakeTrades();

    renderApp("/trades");

    const columns = await headers("Past trades");
    expect(columns).toContain("Duration");
    expect(columns).not.toContain("Return on equity");
  });
});

describe("states", () => {
  test("with no trades at all points to importing", async () => {
    fakeBackend(true);

    renderApp("/trades");

    expect(await screen.findByRole("link", { name: "Import a CSV from Connections" })).toBeTruthy();
  });

  test("with only past trades says there are no open ones", async () => {
    fakeTrades({ open: [] });

    renderApp("/trades");

    expect(await screen.findByText("No open trades.")).toBeTruthy();
  });

  test("a list that doesn't load can be retried", async () => {
    fakeTrades();
    server.use(
      http.get("*/api/v1/trades", () => apiError(503, "database_unavailable"), { once: true }),
      http.get("*/api/v1/trades", () => apiError(503, "database_unavailable"), { once: true }),
      http.get("*/api/v1/trades", () => apiError(503, "database_unavailable"), { once: true }),
      http.get("*/api/v1/trades", () => apiError(503, "database_unavailable"), { once: true }),
    );
    renderApp("/trades");
    await screen.findByText("Couldn't load past trades.", {}, { timeout: 4000 });

    const [retry] = screen.getAllByRole("button", { name: "Retry" });
    fireEvent.click(retry as HTMLElement);

    await waitFor(() => expect(screen.getAllByRole("table").length).toBeGreaterThan(0));
  });

  test("the calendar view starts by asking for months", async () => {
    fakeTrades();
    const app = renderApp("/trades");
    await table("Past trades");

    fireEvent.click(screen.getByRole("tab", { name: "Calendar" }));

    expect(await screen.findByText("Choose the months to show.")).toBeTruthy();
    expect(app.router.state.location.search).toEqual({ view: "calendar" });
  });
});

describe("export", () => {
  /** What was asked for and what was saved. */
  function fakeExport() {
    const asked: URLSearchParams[] = [];
    const saved: Blob[] = [];
    server.use(
      http.get("*/api/v1/export/trades.csv", ({ request }) => {
        asked.push(new URL(request.url).searchParams);
        return HttpResponse.text("asset\nBTC\n", { headers: { "Content-Type": "text/csv" } });
      }),
    );
    URL.createObjectURL = vi.fn((blob: Blob) => {
      saved.push(blob);
      return "blob:trades";
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    return { asked, saved };
  }

  const button = () => screen.findByRole("button", { name: "Export CSV" });

  const exportFrom = async (address: string) => {
    fakeTrades();
    const { asked, saved } = fakeExport();
    renderApp(address);
    await table("Past trades");
    fireEvent.click(await button());
    await waitFor(() => expect(saved).toHaveLength(1));
    return { query: asked[0] as URLSearchParams, file: saved[0] as Blob };
  };

  test.each<[string, Record<string, string>]>([
    ["/trades", { status: "closed", sort: "closed_at", order: "desc" }],
    [
      `/trades?instrument_id=${BTC}&direction=short&outcome=loss&strategy=Breakout`,
      {
        instrument_id: BTC,
        direction: "short",
        outcome: "loss",
        strategy: "Breakout",
        status: "closed",
        sort: "closed_at",
        order: "desc",
      },
    ],
    [
      "/trades?date_field=opened&from_date=2026-05-04&sort=net_pnl&order=asc&page=2&page_size=25",
      {
        date_field: "opened",
        from_date: "2026-05-04",
        status: "closed",
        sort: "net_pnl",
        order: "asc",
      },
    ],
    // The open table's sort has no say.
    ["/trades?open_sort=size", { status: "closed", sort: "closed_at", order: "desc" }],
  ])("asks for what %s shows, on every page", async (address, expected) => {
    const { query, file } = await exportFrom(address);

    query.delete("columns");
    expect(Object.fromEntries(query)).toEqual(expected);
    expect(await file.text()).toBe("asset\nBTC\n");
  });

  const shownByDefault = [
    ...["asset", "contract_type", "direction", "outcome", "opened_at", "closed_at"],
    ...["net_pnl", "r_multiple", "pnl_pct", "duration_seconds", "size", "open_price"],
    ...["close_price", "stop_loss", "take_profit", "expected_rr", "initial_risk", "gross_pnl"],
    ...["fees", "funding", "close_reason", "connection", "strategy", "mistakes", "went_well"],
    ...["notes_md", "review_flags"],
  ];

  test.each<[string, { order: string[]; hidden: string[] } | undefined, string[]]>([
    ["the usual columns", undefined, shownByDefault],
    [
      "your columns, in your order",
      {
        order: ["notes", "net_pnl", "direction"],
        // The two returns are hidden by default, and a saved choice replaces the default.
        hidden: [...shownByDefault, "return_on_margin_pct", "return_on_equity_pct"].filter(
          (id) => !["net_pnl", "direction"].includes(id),
        ),
      },
      // "notes_md" is hidden under the table's own name for it, "notes".
      ["asset", "contract_type", "notes_md", "net_pnl", "direction"],
    ],
  ])("takes %s", async (_, past, expected) => {
    if (past) localStorage.setItem("trades.preferences", JSON.stringify({ past }));

    const { query } = await exportFrom("/trades");

    expect(query.getAll("columns")).toEqual(expected);
  });

  test("is off when no past trade matches", async () => {
    fakeTrades({ past: [] });
    renderApp("/trades?outcome=win");
    await screen.findByText("No trades match these filters.");

    expect(await button()).toHaveProperty("disabled", true);
  });
});

describe("unrealized PnL on open trades (L-8)", () => {
  const cell = async () => {
    const [open] = await rows("Open trades");
    const columns = await headers("Open trades");
    return within(open as HTMLElement).getAllByRole("cell")[
      columns.indexOf("Unrealized PnL")
    ] as HTMLElement;
  };

  test.each([
    ["a gain", {}, "+$12.40", "2026-05-04 14:30 ET"],
    ["a loss", { unrealized_pnl: "-8.1" }, "-$8.10", "2026-05-04 14:30 ET"],
    ["a price from the spot market", { market_type: "spot" }, "+$12.40", "ET · spot"],
  ] as const)("shows %s with the time of the price", async (_case, values, amount, note) => {
    fakeTrades();
    server.use(
      http.get("*/api/v1/trades/unrealized", () => HttpResponse.json({ items: [priced(values)] })),
    );

    renderApp("/trades");
    const unrealized = await cell();

    await waitFor(() => expect(unrealized.textContent).toContain(amount));
    expect(unrealized.textContent).toContain(note);
  });

  test.each([
    [
      "a market with no price",
      () =>
        HttpResponse.json({
          items: [priced({ unrealized_pnl: null, price: null, reason: "No live product" })],
        }),
      "No live product",
    ],
    ["a failed request", () => apiError(503, "database_unavailable"), "Couldn't load the price"],
  ])("is a dash that says why for %s", async (_case, response, reason) => {
    fakeTrades();
    server.use(http.get("*/api/v1/trades/unrealized", response));

    renderApp("/trades");
    const unrealized = await cell();

    await waitFor(() => expect(within(unrealized).getByTitle(reason).textContent).toBe("—"));
  });
});
