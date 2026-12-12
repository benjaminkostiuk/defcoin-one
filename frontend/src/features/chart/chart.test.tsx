import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { CandleSeries, TradeDetail } from "@/client/types.gen";
import ChartPanel from "@/features/chart/ChartPanel";
import type { TradeChartProps } from "@/features/chart/TradeChart";
import type { Changes } from "@/features/journal/saveQueue";
import { apiError, server } from "@/test/server";

const edit = vi.fn();
const chart = vi.fn<(props: TradeChartProps) => void>();

// jsdom has no canvas: the chart is replaced by a button that makes the edit a drag would.
vi.mock("@/features/chart/TradeChart", () => ({
  TradeChart: (props: TradeChartProps) => {
    chart(props);
    return (
      <>
        <button type="button" onClick={() => props.onCommit({ stop_loss: "49500.00" })}>
          drag the stop
        </button>
        <button type="button" onClick={() => props.onNeedMore("older")}>
          pan to the oldest
        </button>
        <button type="button" onClick={() => props.onNeedMore("newer")}>
          pan to the newest
        </button>
      </>
    );
  },
}));
vi.mock("@/features/journal/JournalProvider", () => ({ useSaveQueue: () => ({ edit }) }));

const ID = "3f2b8c1e-5a4d-4f6b-9c7e-1d2a3b4c5d6e";

const trade = (values: Partial<TradeDetail> = {}) =>
  ({
    id: ID,
    instrument: { contract_type: "perpetual_future", base_asset: "BTC" },
    direction: "long",
    status: "closed",
    opened_at: "2026-05-04T17:00:00Z",
    closed_at: "2026-05-04T17:16:00Z",
    size: "0.01",
    open_price: "50000",
    price_decimals: 0,
    stop_loss: "49000",
    take_profit: null,
    expected_rr: null,
    journal_version: 0,
    sources: { stop_loss: "manual", take_profit: null, expected_rr: null },
    fills: [],
    ...values,
  }) as unknown as TradeDetail;

const series = (values: Partial<CandleSeries> = {}): CandleSeries => ({
  supported: true,
  reason: null,
  source: "Coinbase",
  product_id: "BIP-20DEC30-CDE",
  market_type: "perp",
  match_source: "auto",
  interval: "1m",
  available_intervals: ["1m", "5m", "15m", "1h", "4h", "1d"],
  price_decimals: 0,
  candles: [
    {
      time: "2026-05-04T17:00:00Z",
      open: "50000",
      high: "50100",
      low: "49900",
      close: "50050",
      volume: "3",
    },
  ],
  ...values,
});

function show(
  candles: CandleSeries | number,
  tradeValues?: Partial<TradeDetail>,
  changes: Changes = {},
) {
  const requests: string[] = [];
  server.use(
    http.get("*/api/v1/trades/:id/candles", ({ request }) => {
      requests.push(new URL(request.url).searchParams.get("interval") ?? "");
      return typeof candles === "number"
        ? apiError(candles, "market_data_unavailable")
        : HttpResponse.json(candles);
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ChartPanel trade={trade(tradeValues)} changes={changes} />
    </QueryClientProvider>,
  );
  return requests;
}

beforeEach(() => {
  edit.mockClear();
  chart.mockClear();
});

describe("what shows instead of a chart", () => {
  test.each([
    [
      "a market with no chart",
      series({ supported: false, reason: "No live USDC product for ANT", candles: [] }),
      "No chart data for this instrument",
      "No live USDC product for ANT",
    ],
    [
      "a period with no candles",
      series({ candles: [] }),
      "No candles for this period",
      "Try another timeframe",
    ],
  ])("%s", async (_case, response, title, detail) => {
    show(response);

    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByText(new RegExp(detail))).toBeTruthy();
    expect(chart).not.toHaveBeenCalled();
  });

  test("the price source being down gives a retry, not a blank", async () => {
    show(502);

    expect(await screen.findByText("The price source isn't answering.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("the opening timeframe", () => {
  test.each([
    ["a 16 minute trade", { closed_at: "2026-05-04T17:16:00Z" }, "1m"],
    ["a 5 hour trade", { closed_at: "2026-05-04T22:00:00Z" }, "5m"],
    ["a 3 day trade", { closed_at: "2026-05-07T17:00:00Z" }, "1h"],
  ] as const)("%s", async (_case, values, expected) => {
    const requests = show(series(), values);

    await screen.findByRole("button", { name: "drag the stop" });
    expect(requests[0]).toBe(expected);
  });

  test("switching timeframe asks for it and the buttons follow", async () => {
    const requests = show(series());
    await screen.findByRole("button", { name: "drag the stop" });

    fireEvent.click(screen.getByRole("button", { name: "1h" }));

    await waitFor(() => expect(requests).toContain("1h"));
  });

  test("a timeframe the market doesn't have can't be picked", async () => {
    show(series({ available_intervals: ["5m", "1h"] }));
    await screen.findByRole("button", { name: "drag the stop" });

    expect((screen.getByRole("button", { name: "1m" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "1h" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the RR tool", () => {
  test.each([
    ["a stop alone has no tool", {}, {}, null],
    [
      "a stop and a manual ratio give a target",
      {
        expected_rr: "2",
        sources: { stop_loss: "manual", take_profit: null, expected_rr: "manual" },
      },
      {},
      { stop: 49000, target: 52000, rr: 2, targetDerived: true },
    ],
    ["a stop and a target", { take_profit: "52000" }, {}, { stop: 49000, target: 52000, rr: 2 }],
    [
      "a target typed in the form shows at once",
      {},
      { take_profit: "51000" },
      { stop: 49000, target: 51000, rr: 1 },
    ],
    [
      "a target and a ratio give an estimated stop",
      { stop_loss: null, take_profit: "52000", expected_rr: "2" },
      {},
      { stop: 49000, target: 52000, stopDerived: true },
    ],
  ] as const)("%s", async (_case, values, changes, expected) => {
    show(series(), values as Partial<TradeDetail>, changes as Changes);

    await screen.findByRole("button", { name: "drag the stop" });
    fireEvent.click(screen.getByRole("button", { name: "RR tool" }));
    const levels = chart.mock.lastCall?.[0].levels ?? null;
    if (expected === null) {
      expect(levels).toBeNull();
      expect(screen.getByText(/One more value/)).toBeTruthy();
    } else {
      expect(levels).toMatchObject(expected);
    }
  });

  test("the tool is off until you turn it on, and off again", async () => {
    show(series(), { take_profit: "52000" });
    await screen.findByRole("button", { name: "drag the stop" });
    const tool = screen.getByRole("button", { name: "RR tool" });
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    expect(chart.mock.lastCall?.[0].levels).toBeNull();
    // Nothing to explain while it is off, even though a stop alone couldn't draw it.
    expect(screen.queryByText(/One more value/)).toBeNull();

    fireEvent.click(tool);
    await waitFor(() => expect(chart.mock.lastCall?.[0].levels).not.toBeNull());
    expect(tool.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(tool);
    await waitFor(() => expect(chart.mock.lastCall?.[0].levels).toBeNull());
  });

  test("a manual ratio is passed on so a drag can clear it", async () => {
    show(series(), {
      expected_rr: "2",
      sources: { stop_loss: "manual", take_profit: null, expected_rr: "manual" },
    } as Partial<TradeDetail>);

    await screen.findByRole("button", { name: "drag the stop" });
    expect(chart.mock.lastCall?.[0].ratioIsManual).toBe(true);
  });

  test("a drag goes through the save queue as an edit of this trade", async () => {
    show(series(), { journal_version: 3 });

    fireEvent.click(await screen.findByRole("button", { name: "drag the stop" }));

    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ id: ID, version: 3 }), {
      stop_loss: "49500.00",
    });
  });
});

test("panning to either end asks for the next set of candles there", async () => {
  show(series());
  await screen.findByRole("button", { name: "drag the stop" });
  const asked: URLSearchParams[] = [];
  server.use(
    http.get("*/api/v1/trades/:id/candles", ({ request }) => {
      asked.push(new URL(request.url).searchParams);
      return HttpResponse.json(series({ candles: [] }));
    }),
  );

  // The only candle is 17:00, and a request holds 300 of them.
  fireEvent.click(screen.getByRole("button", { name: "pan to the oldest" }));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]?.get("from")).toBe("2026-05-04T12:00:00.000Z");
  expect(asked[0]?.get("to")).toBe("2026-05-04T17:00:00.000Z");

  fireEvent.click(screen.getByRole("button", { name: "pan to the newest" }));
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(asked[1]?.get("from")).toBe("2026-05-04T17:01:00.000Z");
  expect(asked[1]?.get("to")).toBe("2026-05-04T22:01:00.000Z");
});

test("the chart says which source and market it draws", async () => {
  show(series({ source: "Binance", product_id: "BTCUSDT" }));

  expect(await screen.findByText("Binance BTCUSDT (perp)")).toBeTruthy();
});

test("a perp trade drawn on a spot product says so", async () => {
  show(series({ market_type: "spot", product_id: "BTC-USD" }));

  expect(await screen.findByText(/BTC-USD \(spot\)/)).toBeTruthy();
  expect(screen.getByText(/fills may sit off the candle/)).toBeTruthy();
});
