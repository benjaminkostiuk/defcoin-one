// @ts-expect-error: the app is type checked without Node's types.
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { ConnectionResponse, ExchangeResponse, ParseResponse } from "@/client/types.gen";
import { fill, item, parsed } from "@/features/connections/import/fixtures";
import { heading, renderApp } from "@/test/renderApp";
import { apiError, fakeBackend, server } from "@/test/server";

const PAGE = "/connections/1/import";

// jsdom's FormData reaches Node's fetch as an empty file named "blob". With Node's own types an
// upload arrives as it would from a browser.
beforeAll(async () => {
  const form = await new Response(new URLSearchParams()).formData();
  vi.stubGlobal("FormData", form.constructor);
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("File", NodeFile);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const exchange = (csv: boolean): ExchangeResponse => ({
  key: "variational",
  name: "Variational",
  config_fields: [],
  can_test: false,
  capabilities: { csv, api: false, funding: false, orders: false, positions: false },
});

const MAIN: ConnectionResponse = {
  id: "1",
  nickname: "Main",
  exchange: "variational",
  config: {},
  sync_enabled: false,
  last_success_at: null,
  created_at: "2026-01-01T00:00:00Z",
};

const SAMPLE = parsed(
  [
    item(2, "new", fill("a")),
    item(3, "changed", fill("b", { side: "sell", executed_at: "2026-07-05T15:10:00Z" })),
    item(4, "duplicate", fill("c", { kind: "liquidation" })),
    item(5, "skipped", "status: only confirmed rows are imported"),
    item(6, "invalid", "qty: Must be greater than zero"),
  ],
  ["Unrecognized instrument_type: odd"],
);

/** Stand-in for the endpoints the page uses. Files are told apart by name. */
function fakeImport(files: Record<string, ParseResponse>, csv = true) {
  fakeBackend(true);
  const state = { connections: [MAIN], imported: [] as unknown[], uploaded: [] as string[] };
  server.use(
    http.get("*/api/v1/exchanges", () => HttpResponse.json({ items: [exchange(csv)] })),
    http.get("*/api/v1/connections", () => HttpResponse.json({ items: state.connections })),
    http.post("*/api/v1/connections/1/csv/parse", async ({ request }) => {
      const file = (await request.formData()).get("file") as File;
      state.uploaded.push(file.name);
      return HttpResponse.json(files[file.name]);
    }),
    http.post("*/api/v1/connections/1/import", async ({ request }) => {
      state.imported.push(await request.json());
      return HttpResponse.json({ run_id: "run", added: 1, updated: 2, skipped: 3 });
    }),
  );
  return state;
}

const csvFile = (name: string) => new File(["id\n"], name, { type: "text/csv" });

async function choose(...files: File[]) {
  const input = await screen.findByLabelText("CSV files");
  fireEvent.change(input, { target: { files } });
}

const click = async (name: string) => {
  const button = await waitFor(() => {
    const found = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(found.disabled).toBe(false);
    return found;
  });
  fireEvent.click(button);
};

const box = (name: string) => screen.getByRole("checkbox", { name });
const ticked = (name: string) => box(name).getAttribute("aria-checked");

/** The table row of a CSV line. */
function line(number: number) {
  const row = screen.getByRole("cell", { name: String(number) }).closest("tr");
  if (!row) throw new Error("no row");
  return within(row);
}

async function review(response = SAMPLE) {
  const backend = fakeImport({ "trades.csv": response });
  renderApp(PAGE);
  await choose(csvFile("trades.csv"));
  await screen.findByRole("table");
  return backend;
}

describe("review", () => {
  test("shows each row in ET with exact amounts, and only new fills ticked", async () => {
    const backend = await review();

    expect(backend.uploaded).toEqual(["trades.csv"]);
    screen.getByText("Main · Variational");
    screen.getByText("5 rows");
    screen.getByText("Unrecognized instrument_type: odd");

    const first = line(2);
    first.getByText("New");
    first.getByText("2026-01-05 10:10:00");
    first.getByText("BTC");
    first.getByText("Buy");
    first.getByText("0.01");
    first.getByText("50,100.5");
    line(3).getByText("2026-07-05 11:10:00");
    line(4).getByText("Liquidation");

    expect(ticked("Select line 2")).toBe("true");
    expect(ticked("Select line 3")).toBe("false");
    expect(ticked("Select line 4")).toBe("false");
    line(5).getByText("status: only confirmed rows are imported");
    line(6).getByText("qty: Must be greater than zero");
    expect(screen.queryByRole("checkbox", { name: "Select line 5" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Fee" })).toBeNull();
    screen.getByText("1 fill selected");
  });

  test("filters rows, and the header box ticks everything in the filter", async () => {
    await review();

    await click("Changed 1");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    fireEvent.click(box("Select all shown"));
    screen.getByText("2 fills selected · 1 will overwrite a stored fill");

    await click("All 5");
    expect(ticked("Select all shown")).toBe("mixed");
    fireEvent.click(box("Select all shown"));
    screen.getByText("3 fills selected · 1 will overwrite a stored fill");
    fireEvent.click(box("Select all shown"));
    screen.getByText("0 fills selected");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Import 0 fills" }).disabled).toBe(
      true,
    );
  });

  test("shows a hundred rows at a time", async () => {
    const many = Array.from({ length: 101 }, (_, i) => item(i + 2, "new", fill(`f${i}`)));
    await review(parsed(many));

    screen.getByText("Rows 1–100 of 101");
    await click("Next");

    screen.getByText("Rows 101–101 of 101");
    line(102);
    screen.getByText("101 fills selected");
  });

  test("more than 10,000 ticked fills can't be sent", async () => {
    const many = Array.from({ length: 10_001 }, (_, i) => item(i + 2, "new", fill(`f${i}`)));
    await review(parsed(many));

    screen.getByText("10001 fills selected · Import at most 10,000 at a time");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Import 10001 fills" }).disabled,
    ).toBe(true);
  });

  test("a second file joins the table, and can be dropped in", async () => {
    fakeImport({
      "a.csv": parsed([item(2, "new", fill("a"))]),
      "b.csv": parsed([item(2, "new", fill("a")), item(3, "new", fill("b"))]),
    });
    renderApp(PAGE);
    await choose(csvFile("a.csv"));
    await screen.findByRole("table");

    fireEvent.drop(screen.getByRole("region", { name: "Add CSV files" }), {
      dataTransfer: { files: [csvFile("b.csv")], types: ["Files"] },
    });

    await screen.findByRole("cell", { name: "b.csv:3" });
    screen.getByText("2 fills selected");
    expect(ticked("Select line b.csv:2")).toBe("false");

    await click("Remove a.csv");
    expect(ticked("Select line 2")).toBe("true");
  });
});

describe("import", () => {
  test("sends the ticked fills exactly as parsed, then shows the counts", async () => {
    const backend = await review();
    fireEvent.click(box("Select line 3"));

    await click("Import 2 fills");

    await screen.findByText("Import complete");
    screen.getByText("1 added · 2 updated · 3 already stored");
    expect(backend.imported).toEqual([{ fills: [SAMPLE.items[0].fill, SAMPLE.items[1].fill] }]);

    await click("Import more files");
    screen.getByText("Drop trades CSV files here");
    expect(screen.queryByRole("table")).toBeNull();
  });

  test.each([
    [() => apiError(503, "database_unavailable"), "Can't reach the server. Try again."],
    [() => HttpResponse.error(), "Can't reach the server. Try again."],
    [() => apiError(422, "invalid_request"), "Couldn't import the fills. Try again."],
  ])("a failure keeps the selection for another try (%#)", async (respond, message) => {
    const backend = await review();
    server.use(http.post("*/api/v1/connections/1/import", respond, { once: true }));
    fireEvent.click(box("Select line 3"));

    await click("Import 2 fills");
    await screen.findByText(message);
    await click("Import 2 fills");

    await screen.findByText("Import complete");
    expect(backend.imported).toHaveLength(1);
  });
});

describe("a file that can't be read", () => {
  const refused = (status: number, code: string, message: string) => () =>
    HttpResponse.json({ error: { code, message, fields: null } }, { status });

  test.each([
    [422, "invalid_csv", "Missing columns: qty"],
    [422, "too_many_rows", "The file has more than 10000 rows"],
    [413, "file_too_large", "The file is larger than 5 MB"],
  ])("with %s %s says why and offers no retry", async (status, code, message) => {
    fakeImport({});
    server.use(http.post("*/api/v1/connections/1/csv/parse", refused(status, code, message)));
    renderApp(PAGE);

    await choose(csvFile("trades.csv"));

    await screen.findByText(message);
    expect(screen.queryByRole("button", { name: "Retry trades.csv" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    await click("Remove trades.csv");
    expect(screen.queryByText(message)).toBeNull();
  });

  test("because the server is down can be tried again", async () => {
    fakeImport({ "trades.csv": SAMPLE });
    server.use(
      http.post("*/api/v1/connections/1/csv/parse", () => apiError(503, "database_unavailable"), {
        once: true,
      }),
    );
    renderApp(PAGE);
    await choose(csvFile("trades.csv"));
    await screen.findByText("Can't reach the server. Try again.");

    await click("Retry trades.csv");

    await screen.findByRole("table");
  });

  test("because it is over 5 MB is not uploaded", async () => {
    const backend = fakeImport({});
    renderApp(PAGE);

    await choose(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.csv"));

    await screen.findByText("The file is larger than 5 MB");
    expect(backend.uploaded).toEqual([]);
  });
});

describe("the connection", () => {
  test("is reached from its row on the connections page", async () => {
    fakeImport({});
    renderApp("/connections");

    fireEvent.click(await screen.findByRole("link", { name: "Import CSV for Main" }));

    await heading("Import CSV");
    await screen.findByLabelText("CSV files");
  });

  test("has no import link or page without CSV support", async () => {
    fakeImport({}, false);
    const app = renderApp("/connections");
    await screen.findByRole("cell", { name: "Main" });
    expect(screen.queryByRole("link", { name: "Import CSV for Main" })).toBeNull();

    await app.router.navigate({
      to: "/connections/$connectionId/import",
      params: { connectionId: "1" },
    });

    await screen.findByText("This exchange has no CSV import.");
  });

  test("that does not exist is reported", async () => {
    fakeImport({});
    renderApp("/connections/other/import");

    await screen.findByText("This connection no longer exists.");
  });

  test("deleted while you were on the page is reported", async () => {
    const backend = fakeImport({});
    server.use(
      http.post("*/api/v1/connections/1/csv/parse", () => {
        backend.connections = [];
        return apiError(404, "connection_not_found");
      }),
    );
    renderApp(PAGE);

    await choose(csvFile("trades.csv"));

    await screen.findByText("This connection no longer exists.");
  });

  test("that can't be loaded can be retried", async () => {
    fakeImport({});
    server.use(http.get("*/api/v1/connections", () => apiError(404, "x"), { once: true }));
    renderApp(PAGE);
    await screen.findByText("Couldn't load the connection.");

    await click("Retry");

    await screen.findByLabelText("CSV files");
  });
});
