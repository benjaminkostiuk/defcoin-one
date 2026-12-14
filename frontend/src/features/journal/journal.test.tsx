import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { TradeDetail } from "@/client/types.gen";
import { DRAFTS_KEY } from "@/features/journal/saveQueue";
import { renderApp } from "@/test/renderApp";
import { apiError, fakeBackend, server } from "@/test/server";

// jsdom has no canvas to draw a chart on; the chart has its own tests.
vi.mock("@/features/chart/ChartPanel", () => ({ default: () => <p>Chart placeholder</p> }));

const ID = "3f2b8c1e-5a4d-4f6b-9c7e-1d2a3b4c5d6e";
const IMAGE = "/api/v1/images/9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";

function detail(values: Partial<TradeDetail> = {}): TradeDetail {
  const base: TradeDetail = {
    id: ID,
    connection: { id: "c1", nickname: "Main", deleted: false },
    instrument: {
      id: "i1",
      exchange: "variational",
      native_key: "perpetual_future:BTC",
      contract_type: "perpetual_future",
      base_asset: "BTC",
      settle_asset: "USDC",
      price_decimals: null,
    },
    direction: "long",
    status: "closed",
    close_reason: "trade",
    opened_at: "2026-05-04T17:00:00Z",
    closed_at: "2026-05-04T18:30:00Z",
    duration_seconds: 5400,
    size: "0.01",
    open_price: "50000",
    close_price: "51000",
    price_decimals: 0,
    stop_loss: "49000",
    take_profit: null,
    initial_risk: "10",
    gross_pnl: "10",
    fees: "0",
    funding: "0",
    net_pnl: "10",
    pnl_pct: "2",
    return_on_margin_pct: null,
    return_on_equity_pct: null,
    r_multiple: "1",
    expected_rr: null,
    outcome: "win",
    sources: {
      stop_loss: "estimated",
      take_profit: null,
      net_pnl: "computed",
      pnl_pct: "computed",
      return_on_margin_pct: null,
      return_on_equity_pct: null,
      r_multiple: "computed",
      expected_rr: null,
    },
    review_flags: [],
    strategy: null,
    mistakes: null,
    went_well: null,
    journal_version: 0,
    force_breakeven: false,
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
        quantity: "0.01",
        fill_quantity: "0.03",
        fee: null,
      },
    ],
    cash_events: [],
    images: [],
  };
  return { ...base, ...values };
}

/** A stand-in for one trade and its journal, which applies saves as the server would. */
function fakeJournal(initial: Partial<TradeDetail> = {}) {
  fakeBackend(true);
  const state = { trade: detail(initial), saves: [] as Record<string, unknown>[] };
  const row = () => ({ ...state.trade, notes_preview: null });
  server.use(
    http.get("*/api/v1/trades", ({ request }) => {
      const status = new URL(request.url).searchParams.get("status");
      const items = status === state.trade.status ? [row()] : [];
      return HttpResponse.json({ items, total: items.length, page: 1, page_size: 50 });
    }),
    http.get("*/api/v1/trades/:id", ({ params }) =>
      params.id === ID ? HttpResponse.json(state.trade) : apiError(404, "trade_not_found"),
    ),
    http.patch("*/api/v1/trades/:id/journal", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      state.saves.push(body);
      if (body.version !== state.trade.journal_version) return apiError(409, "journal_conflict");
      const { version: _, ...changes } = body;
      const version = state.trade.journal_version + 1;
      state.trade = {
        ...state.trade,
        ...changes,
        journal_version: version,
        journal: { ...state.trade.journal, ...changes, version },
      } as TradeDetail;
      return HttpResponse.json(state.trade);
    }),
  );
  return state;
}

// The summary and unrealized addresses look like a trade's, so they have to be answered first.
const summary = () =>
  server.use(
    http.get("*/api/v1/trades/unrealized", () =>
      HttpResponse.json({
        items: [
          {
            trade_id: ID,
            quantity: "0.01",
            price: "50500",
            price_time: "2026-05-04T18:30:00Z",
            unrealized_pnl: "5",
            supported: true,
            reason: null,
            source: "Coinbase",
            product_id: "BIP-20DEC30-CDE",
            market_type: "perp",
            match_source: "auto",
          },
        ],
      }),
    ),
    http.get("*/api/v1/trades/summary", () =>
      HttpResponse.json({
        count: 1,
        net_pnl: "10",
        wins: 1,
        losses: 0,
        breakevens: 0,
        win_rate_pct: "100",
        total_r: "1",
        missing_r: 0,
      }),
    ),
  );

function setup(initial: Partial<TradeDetail> = {}) {
  const state = fakeJournal(initial);
  summary();
  return state;
}

const drawer = () => screen.findByRole("dialog", { name: "BTC" });
const openDrawer = async () => {
  renderApp(`/trades?trade=${ID}`);
  const dialog = await drawer();
  await within(dialog).findByLabelText("Stop loss");
  return within(dialog);
};

const type = (field: HTMLElement, value: string) => {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("the drawer", () => {
  test("opens from a row, shows the trade, and closes back to the list", async () => {
    setup();
    const { router } = renderApp("/trades");

    fireEvent.click(await screen.findByRole("button", { name: "Open BTC trade" }));

    const dialog = within(await drawer());
    expect(router.state.location.search).toMatchObject({ trade: ID });
    expect(await dialog.findByText("Chart placeholder")).toBeTruthy();
    expect(dialog.getByRole("table", { name: "Fills" }).textContent).toContain("0.01 of 0.03");

    fireEvent.click(dialog.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.search).not.toHaveProperty("trade");
  });

  test("shows what an open trade has gained at the current price", async () => {
    setup({ status: "open", closed_at: null, close_price: null, net_pnl: null, outcome: null });

    const dialog = await openDrawer();

    expect(dialog.getByText("Unrealized PnL")).toBeTruthy();
    expect(await dialog.findByText("+$5.00")).toBeTruthy();
    expect(dialog.getByText("2026-05-04 14:30 ET")).toBeTruthy();
  });

  test.each([
    ["long", "buy", "open", "Open Long", "text-win"],
    ["long", "sell", "close", "Close Long", "text-loss"],
    ["short", "sell", "open", "Open Short", "text-loss"],
    ["short", "buy", "close", "Close Short", "text-win"],
  ] as const)(
    "on a %s trade, a %s to %s reads %j in %s",
    async (direction, side, role, name, color) => {
      const fill = detail().fills[0] as TradeDetail["fills"][number];
      setup({ direction, fills: [{ ...fill, side, role }] });
      const dialog = await openDrawer();

      const fills = within(dialog.getByRole("table", { name: "Fills" }));
      expect(fills.getByText(name).className).toContain(color);
    },
  );

  test.each([
    ["closed", true],
    ["open", false],
  ] as const)("offers result overrides on a %s trade: %s", async (status, offered) => {
    setup({ status, outcome: status === "closed" ? "win" : null });
    const dialog = await openDrawer();

    expect(dialog.queryByLabelText("Net PnL") !== null).toBe(offered);
    expect(dialog.queryByRole("combobox", { name: "Outcome" }) !== null).toBe(offered);
    expect(dialog.getByLabelText("Expected RR")).toBeTruthy();
  });

  test.each([
    ["49000", null],
    ["49,000.00", null],
    ["", null],
    ["48500", "48500"],
  ])("typing %j over an estimate saves %j", async (typed, saved) => {
    const state = setup();
    const dialog = await openDrawer();

    type(dialog.getByLabelText("Stop loss"), typed);

    if (saved === null) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(state.saves).toEqual([]);
    } else {
      await dialog.findByText("Saved");
      expect(state.saves).toEqual([{ version: 0, stop_loss: saved }]);
    }
  });

  test.each([
    ["abc", "Enter a number"],
    ["-5", "Must be greater than zero"],
  ])("refuses %j without saving", async (typed, message) => {
    const state = setup();
    const dialog = await openDrawer();

    type(dialog.getByLabelText("Stop loss"), typed);

    expect((await dialog.findByRole("alert")).textContent).toContain(message);
    expect(state.saves).toEqual([]);
  });

  test("resets an override to automatic", async () => {
    const base = detail();
    const state = setup({
      stop_loss: "48000",
      sources: { ...base.sources, stop_loss: "manual" },
    });
    const dialog = await openDrawer();

    fireEvent.click(dialog.getByRole("button", { name: "Reset Stop loss to automatic" }));

    await waitFor(() => expect(state.saves).toEqual([{ version: 0, stop_loss: null }]));
  });

  test("saves text on leaving the field, with the next version each time", async () => {
    const state = setup();
    const dialog = await openDrawer();

    type(dialog.getByLabelText("Mistakes"), "late entry");
    await dialog.findByText("Saved");
    type(dialog.getByLabelText("What went well"), "patient exit");

    await waitFor(() =>
      expect(state.saves).toEqual([
        { version: 0, mistakes: "late entry" },
        { version: 1, went_well: "patient exit" },
      ]),
    );
    expect((dialog.getByLabelText("Mistakes") as HTMLTextAreaElement).value).toBe("late entry");
  });

  test("shows the notes with their screenshot, without saving them", async () => {
    const base = detail();
    const state = setup({
      journal: { ...base.journal, notes_md: `## Plan\n![screenshot](${IMAGE})` },
    });
    const dialog = await openDrawer();

    const notes = dialog.getByRole("textbox", { name: "Notes" });
    expect(notes.textContent).toContain("Plan");
    expect(notes.textContent).not.toContain("##");
    expect(notes.querySelector(".cm-md-image img")?.getAttribute("src")).toBe(IMAGE);
    expect(state.saves).toEqual([]);
  });

  test("lets you choose when the trade was changed elsewhere", async () => {
    const state = setup();
    const dialog = await openDrawer();
    // Another tab saved since this one loaded.
    state.trade = {
      ...state.trade,
      journal_version: 2,
      journal: { ...state.trade.journal, version: 2, mistakes: "theirs" },
    };

    type(dialog.getByLabelText("Mistakes"), "mine");

    const conflict = within(
      await screen.findByRole("alertdialog", { name: "This trade was changed elsewhere" }),
    );
    expect(conflict.getByText("mine")).toBeTruthy();
    expect(conflict.getByText("theirs")).toBeTruthy();
    fireEvent.click(conflict.getByRole("button", { name: "Keep mine" }));

    await waitFor(() => expect(state.saves.at(-1)).toEqual({ version: 2, mistakes: "mine" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  test("keeps what didn't reach the server for the next visit", async () => {
    setup();
    server.use(http.patch("*/api/v1/trades/:id/journal", () => apiError(503, "unavailable")));
    const dialog = await openDrawer();

    type(dialog.getByLabelText("Mistakes"), "kept");

    expect(await dialog.findByText(/Not saved/)).toBeTruthy();
    cleanup();
    // Leaving tries once more; let that fail before the server "comes back".
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(localStorage.getItem(DRAFTS_KEY)).toContain("kept");

    const state = setup();
    renderApp("/trades");

    await waitFor(() => expect(state.saves).toEqual([{ version: 0, mistakes: "kept" }]));
    await waitFor(() => expect(localStorage.getItem(DRAFTS_KEY)).toBe("{}"));
  });

  test("warns before logging out with unsaved changes", async () => {
    setup();
    server.use(http.patch("*/api/v1/trades/:id/journal", () => apiError(503, "unavailable")));
    const dialog = await openDrawer();
    type(dialog.getByLabelText("Mistakes"), "unsent");
    await dialog.findByText(/Not saved/);
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(
      await screen.findByRole("alertdialog", { name: "Log out with unsaved changes?" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Log out anyway" }));
    await waitFor(() => expect(localStorage.getItem(DRAFTS_KEY)).toBeNull());
  });
});

const pastTable = () => screen.findByRole("table", { name: "Past trades" });

describe("editing in the table", () => {
  const edit = async (column: string) =>
    fireEvent.click(within(await pastTable()).getByRole("button", { name: `Edit ${column}` }));

  test("saves a number on Enter and says so, without opening the trade", async () => {
    const state = setup();
    renderApp("/trades");

    await edit("Stop loss");
    const input = screen.getByRole("textbox", { name: "Stop loss" });
    fireEvent.change(input, { target: { value: "48,750" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("Saved: BTC stop loss")).toBeTruthy();
    expect(state.saves).toEqual([{ version: 0, stop_loss: "48750" }]);
    expect(screen.queryByRole("dialog", { name: "BTC" })).toBeNull();
  });

  test.each([
    ["Escape", "48000"],
    ["Enter", "49000"],
  ])("saves nothing on %s with %j typed", async (key, typed) => {
    const state = setup();
    renderApp("/trades");

    await edit("Stop loss");
    const input = screen.getByRole("textbox", { name: "Stop loss" });
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key });

    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Stop loss" })).toBeNull());
    expect(state.saves).toEqual([]);
  });

  test("marks the values you set with an M", async () => {
    const base = detail();
    setup({
      expected_rr: "2",
      sources: { ...base.sources, net_pnl: "manual", expected_rr: "manual" },
    });
    renderApp("/trades");

    const marks = within(await pastTable()).getAllByTitle("Manual");

    // Net PnL and Expected RR, but not R, which is calculated.
    expect(marks.map((mark) => mark.textContent)).toEqual(["M", "M"]);
  });

  test("sets the outcome to break-even from a menu", async () => {
    const state = setup();
    renderApp("/trades");

    await edit("Outcome");
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Break-even" }));

    await waitFor(() => expect(state.saves).toEqual([{ version: 0, force_breakeven: true }]));
  });

  test("edits long text in a popup", async () => {
    const state = setup();
    renderApp("/trades");

    await edit("Mistakes");
    const box = await screen.findByRole("textbox", { name: "Mistakes" });
    fireEvent.change(box, { target: { value: "chased it" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(state.saves).toEqual([{ version: 0, mistakes: "chased it" }]));
  });

  test.each([
    ["Enter", "  Opening range ", [{ version: 0, strategy: "Opening range" }]],
    ["Escape", "Opening range", []],
  ])("ends a strategy edit with %s", async (key, typed, saves) => {
    const state = setup();
    renderApp("/trades");

    await edit("Strategy");
    // Scoped to the table: the filters have a Strategy list too.
    const cells = within(await pastTable());
    const input = cells.getByRole("combobox", { name: "Strategy" });
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key });

    await waitFor(() => expect(cells.queryByRole("combobox", { name: "Strategy" })).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state.saves).toEqual(saves);
  });

  test("saves a suggested strategy when it is picked", async () => {
    const state = setup();
    server.use(
      http.get("*/api/v1/strategies", () => HttpResponse.json({ items: ["Opening range"] })),
    );
    renderApp("/trades");

    await edit("Strategy");
    fireEvent.click(await screen.findByRole("option", { name: "Opening range" }));

    await waitFor(() => expect(state.saves).toEqual([{ version: 0, strategy: "Opening range" }]));
  });

  test("clicking away from an editor onto a row doesn't open the trade", async () => {
    const state = setup();
    const { router } = renderApp("/trades");

    await edit("Stop loss");
    const input = screen.getByRole("textbox", { name: "Stop loss" });
    fireEvent.change(input, { target: { value: "48000" } });
    const elsewhere = within(await pastTable()).getByText("Main");
    fireEvent.pointerDown(elsewhere);
    fireEvent.blur(input);
    fireEvent.click(elsewhere);

    await waitFor(() => expect(state.saves).toEqual([{ version: 0, stop_loss: "48000" }]));
    expect(router.state.location.search).not.toHaveProperty("trade");

    fireEvent.pointerDown(elsewhere);
    fireEvent.click(elsewhere);

    expect(await drawer()).toBeTruthy();
  });

  test("opens the trade from the notes cell", async () => {
    setup();
    renderApp("/trades");

    await edit("Notes");

    expect(await drawer()).toBeTruthy();
  });
});
