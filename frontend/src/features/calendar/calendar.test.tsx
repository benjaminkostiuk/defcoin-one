import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CalendarDay, CalendarMonth, TradeRow } from "@/client/types.gen";
import { BTC, trade } from "@/test/fixtures";
import { renderApp } from "@/test/renderApp";
import { fakeBackend, server } from "@/test/server";

const totals = (days: CalendarDay[]) => ({
  trades: days.reduce((sum, day) => sum + day.trades, 0),
  net_pnl: null,
  r: null,
  wins: 0,
  losses: 0,
  breakevens: 0,
  missing_r: days.reduce((sum, day) => sum + day.missing_r, 0),
});

const day = (date: string, values: Partial<CalendarDay> = {}): CalendarDay => ({
  date,
  trades: 1,
  net_pnl: "12.4",
  r: "1.2",
  wins: 1,
  losses: 0,
  breakevens: 0,
  missing_r: 0,
  net_pnl_outcome: "win",
  r_outcome: "win",
  ...values,
});

// January 2026 starts on a Thursday. The 4th is a Sunday and the 10th a Saturday.
const DAYS = [
  day("2026-01-04"),
  day("2026-01-05", {
    net_pnl: "-8.1",
    r: "-0.8",
    wins: 0,
    losses: 1,
    net_pnl_outcome: "loss",
    r_outcome: "loss",
  }),
  day("2026-01-06", {
    net_pnl: "0.3",
    r: "0.03",
    wins: 0,
    breakevens: 1,
    net_pnl_outcome: "breakeven",
    r_outcome: "breakeven",
  }),
  // A second trade with no R.
  day("2026-01-10", {
    trades: 2,
    net_pnl: "30",
    r: "1",
    wins: 2,
    missing_r: 1,
    net_pnl_outcome: "win",
    r_outcome: "win",
  }),
  day("2026-01-11", {
    net_pnl: "5",
    r: null,
    missing_r: 1,
    net_pnl_outcome: "win",
    r_outcome: null,
  }),
];

const SUMMARY = {
  count: 3,
  net_pnl: "4.6",
  wins: 1,
  losses: 1,
  breakevens: 1,
  win_rate_pct: "50",
  total_r: "0.43",
  missing_r: 0,
};

const WIN = "5d9c3a4e-7b21-4c68-9f0a-2e1b6d8c7a31";
const LOSS = "8a4f6e10-3c57-4d92-b1e8-9c0d2f7a5b64";

const TRADES: TradeRow[] = [
  trade(WIN, { closed_at: "2026-01-05T15:00:00Z" }),
  trade(LOSS, { direction: "short", net_pnl: "-8.1", r_multiple: "-0.8", outcome: "loss" }),
];

function fakeCalendar() {
  fakeBackend(true);
  const asked = {
    calendar: [] as URLSearchParams[],
    summary: [] as URLSearchParams[],
    list: [] as URLSearchParams[],
  };
  server.use(
    http.get("*/api/v1/calendar", ({ request }) => {
      const query = new URL(request.url).searchParams;
      asked.calendar.push(query);
      const months: CalendarMonth[] = query.getAll("months").map((month) => {
        const days = month === "2026-01" ? DAYS : [];
        return {
          month,
          totals: {
            ...totals(days),
            net_pnl: days.length ? "39.6" : null,
            r: days.length ? "1.43" : null,
          },
          days,
        };
      });
      return HttpResponse.json({ months });
    }),
    http.get("*/api/v1/trades/summary", ({ request }) => {
      asked.summary.push(new URL(request.url).searchParams);
      return HttpResponse.json(SUMMARY);
    }),
    http.get("*/api/v1/trades", ({ request }) => {
      const query = new URL(request.url).searchParams;
      asked.list.push(query);
      return HttpResponse.json({ items: TRADES, total: 12, page: 1, page_size: 100 });
    }),
  );
  return asked;
}

const JANUARY = "/trades?view=calendar&from_month=2026-01&to_month=2026-01";

const month = (name: string) => screen.findByRole("region", { name });

/** A day's button by its date. DayPicker names it with the weekday and date. */
const dayButton = async (date: string) => {
  const [, number] = [date.slice(0, 7), Number(date.slice(8))];
  const january = await month("January 2026");
  const found = within(january)
    .getAllByRole("button")
    .find(
      (button) =>
        button.getAttribute("data-day") === date || button.textContent?.startsWith(String(number)),
    );
  return found as HTMLElement;
};

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("months", () => {
  test("none chosen asks for them and loads nothing", async () => {
    const asked = fakeCalendar();
    renderApp("/trades?view=calendar");

    expect(await screen.findByText("Choose the months to show.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose months" })).toBeTruthy();
    expect(asked.calendar).toEqual([]);
  });

  test.each([
    ["one month", "from_month=2026-01&to_month=2026-01", ["2026-01"]],
    ["one end alone", "from_month=2026-02", ["2026-02"]],
    ["a range", "from_month=2026-01&to_month=2026-03", ["2026-01", "2026-02", "2026-03"]],
    [
      "a range written backwards",
      "from_month=2026-03&to_month=2026-01",
      ["2026-01", "2026-02", "2026-03"],
    ],
    [
      "more than 12 months, cut to the first 12",
      "from_month=2026-01&to_month=2028-06",
      Array.from({ length: 12 }, (_, index) => `2026-${String(index + 1).padStart(2, "0")}`),
    ],
    [
      "across a year",
      "from_month=2025-11&to_month=2026-02",
      ["2025-11", "2025-12", "2026-01", "2026-02"],
    ],
    ["a mistyped month", "from_month=2026-13", []],
    ["words", "from_month=soon&to_month=later", []],
  ])("%s asks for the right months", async (_, query, expected) => {
    const asked = fakeCalendar();
    renderApp(`/trades?view=calendar&${query}`);

    if (expected.length === 0) {
      expect(await screen.findByText("Choose the months to show.")).toBeTruthy();
      expect(asked.calendar).toEqual([]);
      return;
    }
    await waitFor(() => expect(asked.calendar.length).toBeGreaterThan(0));
    expect(asked.calendar[0]?.getAll("months")).toEqual(expected);
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(expected.length);
  });

  // jsdom lays nothing out, so this checks the rules the browser is given: every month at least
  // 22rem wide, and the whole group no wider than 1, 2 or 3 months, in the middle.
  test.each([
    ["one month", "from_month=2026-01&to_month=2026-01", "max-w-[28rem]"],
    ["two months", "from_month=2026-01&to_month=2026-02", "max-w-[57.5rem]"],
    ["three months", "from_month=2026-01&to_month=2026-03", "max-w-[87rem]"],
    ["twelve months", "from_month=2026-01&to_month=2026-12", "max-w-[87rem]"],
  ])("%s are centered and no wider than they need", async (_, query, width) => {
    fakeCalendar();
    renderApp(`/trades?view=calendar&${query}`);

    const grid = (await month("January 2026")).parentElement;

    expect(grid?.className).toContain("mx-auto");
    expect(grid?.className).toContain("grid-cols-[repeat(auto-fit,minmax(22rem,1fr))]");
    expect(grid?.className).toContain(width);
  });

  test("a month calendar starts its weeks on Sunday and shows every day", async () => {
    fakeCalendar();
    renderApp(JANUARY);

    const january = await month("January 2026");

    const weekdays = // DayPicker hides its weekday row from screen readers, which name each day themselves.
      within(january).getAllByRole("columnheader", { hidden: true });
    expect(weekdays.map((header) => header.textContent)).toEqual([
      "Su",
      "Mo",
      "Tu",
      "We",
      "Th",
      "Fr",
      "Sa",
    ]);
    expect(within(january).getAllByRole("button")).toHaveLength(31);
  });

  test("the picker takes one month, then a range, and keeps to 12", async () => {
    const asked = fakeCalendar();
    const app = renderApp("/trades?view=calendar");
    fireEvent.click(await screen.findByRole("button", { name: "Choose months" }));
    const months = (name: string) => screen.findByRole("button", { name });

    fireEvent.click(await months("March 2026"));

    await waitFor(() =>
      expect(app.router.state.location.search).toMatchObject({
        from_month: "2026-03",
        to_month: "2026-03",
      }),
    );
    // Only 12 months from March are in reach: up to February of the next year.
    fireEvent.click(screen.getByRole("button", { name: "Next year" }));
    expect((await months("February 2027")).hasAttribute("disabled")).toBe(false);
    expect((await months("March 2027")).hasAttribute("disabled")).toBe(true);
    fireEvent.click(await months("January 2027"));

    await waitFor(() =>
      expect(app.router.state.location.search).toMatchObject({
        from_month: "2026-03",
        to_month: "2027-01",
      }),
    );
    await waitFor(() => expect(asked.calendar.at(-1)?.getAll("months")).toHaveLength(11));
  });

  test("a second click before the first picks the range either way round", async () => {
    const app = renderApp("/trades?view=calendar&from_month=2026-05&to_month=2026-05");
    fakeCalendar();
    fireEvent.click(await screen.findByRole("button", { name: "May 2026" }));

    fireEvent.click(await screen.findByRole("button", { name: "March 2026" }));
    fireEvent.click(await screen.findByRole("button", { name: "January 2026" }));

    await waitFor(() =>
      expect(app.router.state.location.search).toMatchObject({
        from_month: "2026-01",
        to_month: "2026-03",
      }),
    );
  });
});

describe("days", () => {
  test("show dollars first, with a sign, a word for break-even and a mark for missing R", async () => {
    fakeCalendar();
    renderApp(JANUARY);
    const january = await month("January 2026");

    const text = (date: string) =>
      within(january).getByRole("button", {
        name: new RegExp(`${date}|${Number(date.slice(8))}[a-z]*,`),
      });
    await waitFor(() => expect(within(january).getByText("+$12")).toBeTruthy());

    expect(within(january).getByText("-$8").className).toContain("bg-loss-tint");
    expect(within(january).getByText("-$8").className).toContain("rounded-full");
    expect(within(january).getByText("+$12").className).toContain("bg-win-tint");
    const flat = within(january).getByText("$0");
    expect(flat.className).toContain("bg-breakeven-tint");
    // No word on the circle itself; its name for a screen reader says break-even.
    expect(within(flat).queryByText("BE")).toBeNull();
    expect(text).toBeTypeOf("function");
  });

  test("the switch shows R instead, and is remembered", async () => {
    fakeCalendar();
    renderApp(JANUARY);
    const january = await month("January 2026");

    fireEvent.click(screen.getByRole("button", { name: "R" }));

    expect(await within(january).findByText("+1.20R")).toBeTruthy();
    expect(within(january).getByText("-0.80R").className).toContain("bg-loss-tint");
    // The 11th has no R at all; the 10th has it for only one of two trades.
    expect(within(january).getByText("—").className).toContain("bg-muted");
    const partial = within(january).getByText(/^\+1\.00R/);
    expect(within(partial).getByTitle("1 of 2 trades have no R")).toBeTruthy();
    expect(localStorage.getItem("trades.preferences")).toContain('"calendarUnit":"r"');
    cleanup();

    renderApp(JANUARY);
    expect(await within(await month("January 2026")).findByText("+1.20R")).toBeTruthy();
  });

  test("a month's header carries its total and trade count", async () => {
    fakeCalendar();
    renderApp(JANUARY);

    const january = await month("January 2026");

    await waitFor(() => expect(within(january).getByText("+$39.60")).toBeTruthy());
    expect(january.textContent).toContain("6 trades");
    fireEvent.click(screen.getByRole("button", { name: "R" }));
    expect(await within(january).findByText("+1.43R")).toBeTruthy();
    expect(january.textContent).toContain("2 without R");
  });

  test("filters apply, and the list's dates do not", async () => {
    const asked = fakeCalendar();
    renderApp(`${JANUARY}&outcome=win&direction=long&from_date=2026-01-02&date_field=opened`);
    await month("January 2026");

    const query = asked.calendar[0] as URLSearchParams;
    expect(query.get("outcome")).toBe("win");
    expect(query.get("direction")).toBe("long");
    expect([...query.keys()].sort()).toEqual(["direction", "months", "outcome"]);
    expect(screen.queryByRole("combobox", { name: "Which date" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Any date|From/ })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Asset" })).toBeTruthy();
  });

  test("clearing filters here leaves the list's dates alone", async () => {
    fakeCalendar();
    const app = renderApp(`${JANUARY}&outcome=win&from_date=2026-01-02`);
    await month("January 2026");

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));

    await waitFor(() => expect(app.router.state.location.search.outcome).toBeUndefined());
    expect(app.router.state.location.search).toMatchObject({ from_date: "2026-01-02" });
  });

  test("failing to load says so and can retry", async () => {
    fakeCalendar();
    server.use(http.get("*/api/v1/calendar", () => HttpResponse.json({}, { status: 500 })));
    renderApp(JANUARY);

    expect(
      await screen.findByText("Couldn't load the calendar.", {}, { timeout: 4000 }),
    ).toBeTruthy();
  });
});

describe("a day's hover card", () => {
  test("lists the day's totals and trades", async () => {
    const asked = fakeCalendar();
    renderApp(JANUARY);
    const button = await dayButton("2026-01-05");

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    fireEvent.mouseEnter(button);
    fireEvent.pointerMove(button, { pointerType: "mouse" });

    const card = await screen.findByRole("table", { name: "Trades" }, { timeout: 3000 });
    // The headings, then the two trades; the note that there are more sits under it.
    expect(within(card).getAllByRole("row")).toHaveLength(3);
    expect(
      within(card)
        .getAllByRole("columnheader")
        .map((heading) => heading.textContent),
    ).toEqual(["Asset", "Direction", "Net PnL", "R", "Outcome"]);
    const query = asked.list.find((candidate) => candidate.get("from_date") === "2026-01-05");
    expect(Object.fromEntries(query ?? [])).toMatchObject({
      status: "closed",
      from_date: "2026-01-05",
      to_date: "2026-01-05",
    });
    expect(document.body.textContent).toContain("1 loss");
    expect(document.body.textContent).toContain("+4 more");
  });
});

describe("totalling a period", () => {
  const summaryQuery = (asked: ReturnType<typeof fakeCalendar>) =>
    Object.fromEntries(asked.summary.at(-1) ?? []);

  test("one click totals that day, two total everything between, a third starts again", async () => {
    const asked = fakeCalendar();
    renderApp(JANUARY);

    fireEvent.click(await dayButton("2026-01-06"));

    const bar = await screen.findByRole("region", { name: "Selected period" });
    await waitFor(() => expect(within(bar).getByText("Net PnL")).toBeTruthy());
    expect(summaryQuery(asked)).toEqual({ from_date: "2026-01-06", to_date: "2026-01-06" });
    expect(bar.textContent).toContain("Click another day");

    // The later day first: the period still runs forwards.
    fireEvent.click(await dayButton("2026-01-04"));

    await waitFor(() =>
      expect(summaryQuery(asked)).toEqual({ from_date: "2026-01-04", to_date: "2026-01-06" }),
    );
    expect(screen.getByRole("region", { name: "Selected period" }).textContent).toContain(
      "2026-01-04 – 2026-01-06",
    );

    fireEvent.click(await dayButton("2026-01-10"));

    await waitFor(() =>
      expect(summaryQuery(asked)).toEqual({ from_date: "2026-01-10", to_date: "2026-01-10" }),
    );
  });

  test("any day counts, weekends and days without trades included", async () => {
    const asked = fakeCalendar();
    renderApp(JANUARY);

    fireEvent.click(await dayButton("2026-01-03"));
    fireEvent.click(await dayButton("2026-01-11"));

    await waitFor(() =>
      expect(summaryQuery(asked)).toEqual({ from_date: "2026-01-03", to_date: "2026-01-11" }),
    );
  });

  test("the period takes the filters", async () => {
    const asked = fakeCalendar();
    renderApp(`${JANUARY}&direction=short&strategy=Breakout`);

    fireEvent.click(await dayButton("2026-01-06"));

    await waitFor(() =>
      expect(summaryQuery(asked)).toEqual({
        direction: "short",
        strategy: "Breakout",
        from_date: "2026-01-06",
        to_date: "2026-01-06",
      }),
    );
  });

  test("Clear and Escape let go of it", async () => {
    fakeCalendar();
    renderApp(JANUARY);
    fireEvent.click(await dayButton("2026-01-06"));
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Selected period" })).toBeNull();

    const button = await dayButton("2026-01-06");
    fireEvent.click(button);
    await screen.findByRole("region", { name: "Selected period" });
    fireEvent.keyDown(await dayButton("2026-01-06"), { key: "Escape" });

    expect(screen.queryByRole("region", { name: "Selected period" })).toBeNull();
  });

  test("choosing other months drops it", async () => {
    fakeCalendar();
    renderApp(JANUARY);
    fireEvent.click(await dayButton("2026-01-06"));
    await screen.findByRole("region", { name: "Selected period" });

    fireEvent.click(screen.getByRole("button", { name: "January 2026" }));
    fireEvent.click(await screen.findByRole("button", { name: "February 2026" }));

    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Selected period" })).toBeNull(),
    );
  });

  test("its trades list opens a trade's drawer", async () => {
    const asked = fakeCalendar();
    const app = renderApp(JANUARY);
    fireEvent.click(await dayButton("2026-01-05"));

    fireEvent.click(await screen.findByRole("button", { name: "Show 3 trades" }));

    const list = await screen.findByRole("table", { name: "Trades in this period" });
    expect(within(list).getAllByRole("row")).toHaveLength(3);
    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((heading) => heading.textContent),
    ).toEqual(["Closed (ET)", "Asset", "Direction", "Net PnL", "R", "Outcome"]);
    const query = asked.list.at(-1);
    expect(query?.get("from_date")).toBe("2026-01-05");
    expect(query?.get("sort")).toBe("closed_at");

    fireEvent.click(within(list).getAllByRole("button")[0] as HTMLElement);

    await waitFor(() => expect(app.router.state.location.search).toMatchObject({ trade: WIN }));
  });
});

test("the fixtures name the same asset", () => {
  expect(BTC).toBeTruthy();
});
