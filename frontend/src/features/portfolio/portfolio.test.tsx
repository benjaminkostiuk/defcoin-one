import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test } from "vitest";
import type { PortfolioPnl } from "@/client/types.gen";
import { MASK, MASK_KEY } from "@/lib/mask";
import { heading, renderApp } from "@/test/renderApp";
import { apiError, fakeBackend, server } from "@/test/server";

const PNL: PortfolioPnl = {
  range: "30d",
  from_date: "2026-01-14",
  to_date: "2026-01-16",
  starting_pnl: "100",
  ending_pnl: "85.25",
  change_pnl: "-14.75",
  trades: 3,
  points: [
    { date: "2026-01-14", net_pnl: "0", cumulative_pnl: "100" },
    { date: "2026-01-15", net_pnl: "15.25", cumulative_pnl: "115.25" },
    { date: "2026-01-16", net_pnl: "-30", cumulative_pnl: "85.25" },
  ],
};

/** Answers every range, and records which were asked for. */
function fakePortfolio(pnl: Partial<PortfolioPnl> = {}) {
  const asked: (string | null)[] = [];
  server.use(
    http.get("*/api/v1/portfolio/pnl", ({ request }) => {
      const range = new URL(request.url).searchParams.get("range");
      asked.push(range);
      return HttpResponse.json({ ...PNL, ...pnl, range: range ?? "30d" });
    }),
  );
  return asked;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const totals = () => screen.findByLabelText("Totals");

describe("landing", () => {
  test.each(["/", "/portfolio"])("%s shows the portfolio", async (path) => {
    fakeBackend(true);
    fakePortfolio();

    const { router } = renderApp(path);

    await heading("Portfolio");
    expect(router.state.location.pathname).toBe("/portfolio");
  });

  test("the side panel links to it first, and marks it as the current page", async () => {
    fakeBackend(true);
    fakePortfolio();
    renderApp("/");

    const links = within(await screen.findByRole("navigation", { name: "Main" })).getAllByRole(
      "link",
    );

    expect(links.map((link) => link.textContent)).toEqual(["Portfolio", "Trades", "Connections"]);
    expect(links[0]?.hasAttribute("data-active")).toBe(true);
  });
});

describe("the figures", () => {
  test("show the total, the change over the range and the trades closed, with signs", async () => {
    fakeBackend(true);
    fakePortfolio();
    renderApp("/portfolio");

    const figures = await totals();

    expect(figures.textContent).toContain("+$85.25");
    expect(figures.textContent).toContain("-$14.75");
    expect(figures.textContent).toContain("Change, 30 days");
    expect(within(figures).getByText("3")).toBeTruthy();
  });

  test("are hidden by the mask, and so is the axis", async () => {
    localStorage.setItem(MASK_KEY, "true");
    fakeBackend(true);
    fakePortfolio();
    renderApp("/portfolio");

    const figures = await totals();

    expect(figures.textContent).not.toContain("85.25");
    expect(figures.textContent).not.toContain("14.75");
    expect(figures.textContent).toContain(MASK);
    await waitFor(() => expect(document.body.textContent).not.toMatch(/\$\d/));
  });

  test("a range with no trades says so", async () => {
    fakeBackend(true);
    fakePortfolio({ trades: 0, starting_pnl: "0", ending_pnl: "0", change_pnl: "0" });
    renderApp("/portfolio");

    await screen.findByText("No closed trades in this range.");
  });
});

describe("the range", () => {
  test("starts at 30 days", async () => {
    fakeBackend(true);
    const asked = fakePortfolio();
    renderApp("/portfolio");

    await totals();

    expect(asked).toEqual(["30d"]);
    expect(screen.getByRole("button", { name: "30 days" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  test.each([
    ["7 days", "7d"],
    ["6 months", "6m"],
    ["Year to date", "ytd"],
    ["1 year", "1y"],
    ["5 years", "5y"],
  ])("%s asks for %s and is kept in the address", async (name, range) => {
    fakeBackend(true);
    const asked = fakePortfolio();
    const { router } = renderApp("/portfolio");
    await totals();

    fireEvent.click(screen.getByRole("button", { name }));

    await waitFor(() => expect(asked.at(-1)).toBe(range));
    expect(router.state.location.search).toEqual({ range });
    expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
  });

  test("pressing the chosen range again keeps it", async () => {
    fakeBackend(true);
    fakePortfolio();
    const { router } = renderApp("/portfolio?range=1y");
    await totals();

    fireEvent.click(screen.getByRole("button", { name: "1 year" }));

    expect(router.state.location.search).toEqual({ range: "1y" });
    expect(screen.getByRole("button", { name: "1 year" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  test.each(["?range=all", "?range=", "?range=7D", "?range[]=7d"])(
    "an address with %s falls back to 30 days",
    async (query) => {
      fakeBackend(true);
      const asked = fakePortfolio();
      renderApp(`/portfolio${query}`);

      await totals();

      expect(asked).toEqual(["30d"]);
    },
  );
});

describe("when the data won't load", () => {
  test("it says so and can retry", async () => {
    fakeBackend(true);
    server.use(http.get("*/api/v1/portfolio/pnl", () => apiError(503, "database_unavailable")));
    renderApp("/portfolio");

    await screen.findByText("Couldn't load the portfolio.");
    fakePortfolio();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await totals();
  });
});
