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
  can_test = false,
): ExchangeResponse => ({
  key,
  name,
  config_fields,
  can_test,
  capabilities: { csv: true, api: false, funding: false, orders: false, positions: false },
});

const VARIATIONAL = exchange("variational", "Variational");

const PLAIN = { default: null, description: null, pattern: null };

const ADDRESS = "0xAbCdEf0123456789aBcDeF0123456789abcdef01";
const OTHER_ADDRESS = "0x1111111111111111111111111111111111111111";
const PRIVATE_KEY = `0x${"ab12".repeat(16)}`;

const HYPERLIQUID = exchange(
  "hyperliquid",
  "Hyperliquid",
  [
    {
      name: "address",
      label: "Wallet address",
      type: "string",
      required: true,
      default: null,
      description: "The 0x address of your account or sub-account. Never a private key.",
      pattern: "^0x[0-9a-fA-F]{40}$",
    },
  ],
  true,
);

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
    { ...PLAIN, name: "account", label: "Account", type: "string", required: true },
    { ...PLAIN, name: "note", label: "Note", type: "string", required: false },
    {
      ...PLAIN,
      name: "testnet",
      label: "Testnet",
      type: "boolean",
      required: false,
      default: false,
    },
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

describe("add with a check by the exchange", () => {
  const checks: unknown[] = [];

  const answers = {
    pass: () => HttpResponse.json({ ok: true }),
    reject: () =>
      HttpResponse.json(
        {
          error: {
            code: "invalid_request",
            message: "The request is not valid",
            fields: { "config.address": "No Hyperliquid account has used this address" },
          },
        },
        { status: 422 },
      ),
    down: () =>
      HttpResponse.json(
        { error: { code: "exchange_unreachable", message: "Couldn't reach Hyperliquid" } },
        { status: 503 },
      ),
  };

  function open(answer: () => Response | Promise<Response> = answers.pass) {
    checks.length = 0;
    const backend = fakeConnections([], [HYPERLIQUID]);
    server.use(
      http.post("*/api/v1/connections/test", async ({ request }) => {
        checks.push(await request.json());
        return answer();
      }),
    );
    renderApp("/connections");
    return backend;
  }

  const addButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Add" });

  test("Add waits for the pasted address to pass, then creates it", async () => {
    const backend = open();
    await openAdd("Main");
    expect(screen.getByText(/Never a private key/)).toBeTruthy();
    expect(addButton().disabled).toBe(true);

    type("Wallet address", ADDRESS);

    const status = await screen.findByRole("status");
    expect(status.textContent).toBe("Connection Successful");
    expect(status.querySelector("svg")).not.toBeNull();
    expect(checks).toEqual([{ exchange: "hyperliquid", config: { address: ADDRESS } }]);
    await click("Add");
    await closed();
    expect(backend.created).toEqual([
      { exchange: "hyperliquid", nickname: "Main", config: { address: ADDRESS } },
    ]);
  });

  test.each([
    ["a private key", PRIVATE_KEY, "That looks like a private key. Never paste one here."],
    ["a private key without 0x", PRIVATE_KEY.slice(2), "That looks like a private key."],
    ["a short address", ADDRESS.slice(0, -1), "Wallet address isn't in the right format."],
    ["no 0x", ADDRESS.slice(2), "Wallet address isn't in the right format."],
  ])("%s is never sent to be checked", async (_case, pasted, message) => {
    open();
    await openAdd("Main");

    type("Wallet address", pasted);

    await screen.findByText(new RegExp(message.replace(/[.]/g, "\\.")));
    expect(addButton().disabled).toBe(true);
    expect(checks).toEqual([]);
    // A key does not stay in the box.
    const typed = screen.getByLabelText<HTMLInputElement>("Wallet address").value;
    expect(typed).toBe(pasted === PRIVATE_KEY || pasted === PRIVATE_KEY.slice(2) ? "" : pasted);
  });

  test("an address the exchange refuses keeps Add disabled and says why", async () => {
    const backend = open(answers.reject);
    await openAdd("Main");

    type("Wallet address", ADDRESS);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("No Hyperliquid account has used this address");
    expect(alert.querySelector("svg")).not.toBeNull();
    expect(addButton().disabled).toBe(true);
    expect(backend.created).toEqual([]);
  });

  test("an exchange that cannot be reached blocks Add until a retry passes", async () => {
    let answer = answers.down;
    const backend = open(() => answer());
    await openAdd("Main");

    type("Wallet address", ADDRESS);

    await screen.findByText(/Couldn't check with Hyperliquid/);
    expect(addButton().disabled).toBe(true);
    answer = answers.pass;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Connection Successful");
    await click("Add");
    await closed();
    expect(backend.created).toHaveLength(1);
  });

  test("Enter cannot submit past the check", async () => {
    const backend = open(answers.reject);
    await openAdd("Main");
    type("Wallet address", ADDRESS);
    await screen.findByText("No Hyperliquid account has used this address");

    const form = screen.getByRole("dialog").querySelector("form");
    fireEvent.submit(form as HTMLFormElement);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(backend.created).toEqual([]);
  });

  test("editing the address drops the pass until the new one is checked", async () => {
    const releases: (() => void)[] = [];
    open(
      () =>
        new Promise<Response>((resolve) => {
          releases.push(() => resolve(answers.pass()));
        }),
    );
    await openAdd("Main");

    type("Wallet address", ADDRESS);
    await waitFor(() => expect(releases).toHaveLength(1));
    type("Wallet address", OTHER_ADDRESS);
    await waitFor(() => expect(releases).toHaveLength(2));
    // The answer for the old address comes back late and must not count.
    releases[0]();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(addButton().disabled).toBe(true);
    expect(screen.getByText("Checking with Hyperliquid…")).toBeTruthy();

    releases[1]();
    await screen.findByText("Connection Successful");
    expect(addButton().disabled).toBe(false);
    expect(checks).toEqual([
      { exchange: "hyperliquid", config: { address: ADDRESS } },
      { exchange: "hyperliquid", config: { address: OTHER_ADDRESS } },
    ]);
  });

  test("a duplicate address shows on the field when adding", async () => {
    open();
    server.use(
      http.post("*/api/v1/connections", () =>
        HttpResponse.json(
          {
            error: {
              code: "address_taken",
              message: "Another connection already uses this address",
              fields: { "config.address": "Already connected" },
            },
          },
          { status: 409 },
        ),
      ),
    );
    await openAdd("Main");
    type("Wallet address", ADDRESS);
    await screen.findByText("Connection Successful");

    await click("Add");

    await screen.findByText("Already connected");
  });

  test("an exchange with no check is not held back", async () => {
    fakeConnections([]);
    renderApp("/connections");

    await openAdd("Main");

    expect(addButton().disabled).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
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
