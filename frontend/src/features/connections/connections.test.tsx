import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import type { ConfigField, ConnectionResponse, ExchangeResponse } from "@/client/types.gen";
import { renderApp } from "@/test/renderApp";
import { apiError, fakeBackend, server } from "@/test/server";

const exchange = (
  key: string,
  name: string,
  config_fields: ConfigField[] = [],
): ExchangeResponse => ({
  key,
  name,
  config_fields,
  capabilities: { csv: true, api: false, funding: false, orders: false, positions: false },
});

const VARIATIONAL = exchange("variational", "Variational");

const connection = (id: string, nickname: string): ConnectionResponse => ({
  id,
  nickname,
  exchange: "variational",
  config: {},
  sync_enabled: false,
  last_success_at: null,
  created_at: "2026-01-01T00:00:00Z",
});

/** Stateful stand-in for the connection endpoints. Records what was sent. */
function fakeConnections(
  items: ConnectionResponse[],
  exchanges: ExchangeResponse[] = [VARIATIONAL],
) {
  fakeBackend(true);
  const state = {
    items: [...items],
    created: [] as unknown[],
    renamed: [] as unknown[],
    deleted: [] as string[],
  };
  server.use(
    http.get("*/api/v1/exchanges", () => HttpResponse.json({ items: exchanges })),
    http.get("*/api/v1/connections", () => HttpResponse.json({ items: state.items })),
    http.post("*/api/v1/connections", async ({ request }) => {
      const body = (await request.json()) as { nickname: string };
      state.created.push(body);
      const added = connection("new", body.nickname);
      state.items.push(added);
      return HttpResponse.json(added, { status: 201 });
    }),
    http.patch("*/api/v1/connections/:id", async ({ request, params }) => {
      const body = (await request.json()) as { nickname: string };
      state.renamed.push(body);
      state.items = state.items.map((item) =>
        item.id === params.id ? { ...item, ...body } : item,
      );
      return HttpResponse.json(state.items[0]);
    }),
    http.delete("*/api/v1/connections/:id", ({ request, params }) => {
      state.deleted.push(new URL(request.url).search);
      state.items = state.items.filter((item) => item.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return state;
}

// Looked up again on each try: a page that is still loading can replace its buttons.
const click = async (name: string) => {
  const button = await waitFor(() => {
    const found = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(found.disabled).toBe(false);
    return found;
  });
  fireEvent.click(button);
};

const type = (label: string, value: string) =>
  fireEvent.input(screen.getByLabelText(label), { target: { value } });

const closed = () =>
  waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

async function openAdd(nickname: string) {
  await click("Add connection");
  await screen.findByRole("dialog");
  type("Nickname", nickname);
}

describe("list", () => {
  test("shows each connection with its exchange and how it collects", async () => {
    fakeConnections([connection("1", "Main"), connection("2", "Spare")]);

    renderApp("/connections");

    const row = (await screen.findByRole("cell", { name: "Main" })).closest("tr");
    if (!row) throw new Error("no row");
    await within(row).findByText("Variational");
    within(row).getByText("CSV upload");
    screen.getByRole("cell", { name: "Spare" });
  });

  test("says when there are none, with one way to add", async () => {
    fakeConnections([]);

    renderApp("/connections");

    await screen.findByText("No connections yet.");
    expect(screen.getAllByRole("button", { name: "Add connection" })).toHaveLength(1);
  });

  test("a failed load can be retried", async () => {
    fakeConnections([connection("1", "Main")]);
    server.use(http.get("*/api/v1/connections", () => apiError(404, "not_found"), { once: true }));

    renderApp("/connections");
    await screen.findByText("Couldn't load connections.");
    await click("Retry");

    await screen.findByRole("cell", { name: "Main" });
  });

  test("without the exchange list, connections show but none can be added", async () => {
    fakeConnections([connection("1", "Main")]);
    server.use(http.get("*/api/v1/exchanges", () => apiError(404, "not_found")));

    renderApp("/connections");

    await screen.findByText("Couldn't load the exchanges, so you can't add a connection.");
    await screen.findByRole("cell", { name: "variational" });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add connection" }).disabled).toBe(
      true,
    );
  });
});

describe("add", () => {
  test("sends the trimmed nickname and shows the new row", async () => {
    const backend = fakeConnections([]);
    renderApp("/connections");

    await openAdd("  Main  ");
    await click("Add");

    await screen.findByRole("cell", { name: "Main" });
    await closed();
    expect(backend.created).toEqual([{ exchange: "variational", nickname: "Main", config: {} }]);
  });

  const SETTINGS: ConfigField[] = [
    { name: "account", label: "Account", type: "string", required: true, default: null },
    { name: "note", label: "Note", type: "string", required: false, default: null },
    { name: "testnet", label: "Testnet", type: "boolean", required: false, default: false },
  ];

  test("builds inputs from any exchange's settings (C-5)", async () => {
    const backend = fakeConnections([], [exchange("made-up", "Made Up", SETTINGS)]);
    renderApp("/connections");
    await openAdd("Main");

    await click("Add");
    await screen.findByText("Account is required.");
    type("Account", "abc");
    fireEvent.click(screen.getByRole("checkbox", { name: "Testnet" }));
    await click("Add");

    await closed();
    // The empty optional text is left out.
    expect(backend.created).toEqual([
      { exchange: "made-up", nickname: "Main", config: { account: "abc", testnet: true } },
    ]);
  });

  test("with several exchanges, one must be chosen", async () => {
    const backend = fakeConnections([], [VARIATIONAL, exchange("other", "Other")]);
    renderApp("/connections");
    await openAdd("Main");

    await click("Add");

    await screen.findByText("Choose an exchange.");
    expect(backend.created).toEqual([]);
  });

  test.each([
    ["blank", "", "Enter a nickname."],
    ["spaces only", "   ", "Enter a nickname."],
    ["too long", "a".repeat(65), "Use 64 characters or fewer."],
    ["control character", "a\u0007b", "Remove the control characters."],
  ])("a %s nickname is refused before sending", async (_case, nickname, message) => {
    const backend = fakeConnections([]);
    renderApp("/connections");

    await openAdd(nickname);
    await click("Add");

    await screen.findByText(message);
    expect(backend.created).toEqual([]);
  });

  const invalid = (fields: Record<string, string>) => () =>
    HttpResponse.json(
      { error: { code: "invalid_request", message: "The request is not valid", fields } },
      { status: 422 },
    );

  test.each([
    [
      "a taken nickname",
      () =>
        HttpResponse.json(
          {
            error: { code: "nickname_taken", message: "m", fields: { nickname: "Already in use" } },
          },
          { status: 409 },
        ),
      "Already in use",
    ],
    ["an invalid field", invalid({ nickname: "Too odd" }), "Too odd"],
    ["a field the form lacks", invalid({ other: "x" }), "Couldn't add the connection. Try again."],
    [
      "database down",
      () => apiError(503, "database_unavailable"),
      "Can't reach the server. Try again.",
    ],
    ["network failure", () => HttpResponse.error(), "Can't reach the server. Try again."],
  ])("%s is explained and the input kept", async (_case, respond, message) => {
    fakeConnections([]);
    server.use(http.post("*/api/v1/connections", respond));
    renderApp("/connections");

    await openAdd("Main");
    await click("Add");

    await screen.findByText(message);
    screen.getByRole("dialog");
    expect(screen.getByLabelText<HTMLInputElement>("Nickname").value).toBe("Main");
  });
});

describe("rename", () => {
  test.each([
    ["Spare", [{ nickname: "Spare" }]],
    ["Main", []],
  ])("saving %j sends %j", async (nickname, sent) => {
    const backend = fakeConnections([connection("1", "Main")]);
    renderApp("/connections");

    await click("Rename Main");
    await screen.findByRole("dialog");
    expect(screen.getByLabelText<HTMLInputElement>("Nickname").value).toBe("Main");
    type("Nickname", nickname);
    await click("Save");

    await closed();
    await screen.findByRole("cell", { name: nickname });
    expect(backend.renamed).toEqual(sent);
  });
});

describe("delete", () => {
  test.each([
    [false, "Delete connection", "?erase_trades=false"],
    [true, "Delete and erase", "?erase_trades=true"],
  ])("with erase %s", async (erase, confirm, query) => {
    const backend = fakeConnections([connection("1", "Main")]);
    renderApp("/connections");

    await click("Delete Main");
    await screen.findByRole("alertdialog");
    if (erase) fireEvent.click(screen.getByRole("checkbox"));
    await click(confirm);

    await closed();
    await screen.findByText("No connections yet.");
    expect(backend.deleted).toEqual([query]);
  });

  test("the erase box starts unticked each time", async () => {
    const backend = fakeConnections([connection("1", "Main")]);
    renderApp("/connections");

    await click("Delete Main");
    fireEvent.click(await screen.findByRole("checkbox"));
    await click("Cancel");
    await closed();
    await click("Delete Main");

    expect((await screen.findByRole("checkbox")).getAttribute("aria-checked")).toBe("false");
    expect(backend.deleted).toEqual([]);
  });

  test("a failure keeps the dialog open", async () => {
    fakeConnections([connection("1", "Main")]);
    server.use(
      http.delete("*/api/v1/connections/:id", () => apiError(503, "database_unavailable")),
    );
    renderApp("/connections");

    await click("Delete Main");
    await click("Delete connection");

    await screen.findByText("Can't reach the server. Try again.");
    screen.getByRole("alertdialog");
  });
});

test.each([
  ["Rename Main", "Save", "patch"],
  ["Delete Main", "Delete connection", "delete"],
] as const)("%s on a connection already gone reloads the list", async (open, confirm, method) => {
  const backend = fakeConnections([connection("1", "Main")]);
  server.use(
    http[method]("*/api/v1/connections/:id", () => {
      backend.items = [];
      return apiError(404, "connection_not_found");
    }),
  );
  renderApp("/connections");

  await click(open);
  if (method === "patch") type("Nickname", "Spare");
  await click(confirm);

  await closed();
  await screen.findByText("No connections yet.");
});
