import { fireEvent, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import { heading, renderApp, submitPassword } from "@/test/renderApp";
import { apiError, fakeBackend, server } from "@/test/server";

const BAD_GATEWAY = () => new HttpResponse("<html>Bad gateway</html>", { status: 502 });
const OFFLINE = () => HttpResponse.error();

describe("logged out", () => {
  test.each(["/", "/portfolio", "/trades", "/connections", "/no-such-page"])(
    "%s asks to log in",
    async (path) => {
      fakeBackend(false);

      const { router } = renderApp(path);

      await screen.findByLabelText("Password");
      expect(router.state.location.pathname).toBe("/login");
      expect(screen.queryByRole("navigation")).toBeNull();
    },
  );

  test("logging in from the front page lands on the portfolio", async () => {
    fakeBackend(false);
    const { router } = renderApp("/");

    await submitPassword("anything");

    await heading("Portfolio");
    expect(router.state.location.pathname).toBe("/portfolio");
  });

  test("logging in returns to the page asked for", async () => {
    const backend = fakeBackend(false);
    const { queryClient, router } = renderApp("/connections");

    await submitPassword("leak-canary");

    await heading("Connections");
    expect(router.state.location.pathname).toBe("/connections");
    expect(backend.logins).toEqual([{ password: "leak-canary" }]);
    const cached = [
      ...queryClient
        .getQueryCache()
        .getAll()
        .map((query) => [query.queryKey, query.state.data]),
      ...queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    ];
    expect(JSON.stringify(cached)).not.toContain("leak-canary");
  });

  test.each([
    ["wrong password", () => apiError(401, "wrong_password"), "Wrong password."],
    [
      "rate limit",
      () => apiError(429, "too_many_attempts", { "Retry-After": "61" }),
      "Too many failed tries. Try again in 2 minutes.",
    ],
    [
      "rate limit without a wait",
      () => apiError(429, "too_many_attempts"),
      "Too many failed tries. Try again later.",
    ],
    [
      "foreign origin",
      () => apiError(403, "origin_not_allowed"),
      "This address isn't allowed to log in.",
    ],
    [
      "database down",
      () => apiError(503, "database_unavailable"),
      "Can't reach the server. Try again.",
    ],
    ["proxy error page", BAD_GATEWAY, "Can't reach the server. Try again."],
    ["network failure", OFFLINE, "Can't reach the server. Try again."],
  ])("%s is explained and the field cleared", async (_case, respond, message) => {
    fakeBackend(false);
    server.use(http.post("*/api/v1/auth/login", respond));
    const { router } = renderApp("/login");

    const field = await submitPassword("anything");

    expect((await screen.findByRole("alert")).textContent).toBe(message);
    await waitFor(() => expect(field.value).toBe(""));
    expect(router.state.location.pathname).toBe("/login");
  });

  test("a login whose cookie is not kept says so", async () => {
    fakeBackend(false);
    server.use(
      http.post("*/api/v1/auth/login", () =>
        HttpResponse.json({ method: "session", expires_at: "2030-01-01T00:00:00Z" }),
      ),
    );
    renderApp("/login");

    await submitPassword("anything");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Your browser didn't keep the session cookie.",
    );
  });

  test("an empty password is not sent", async () => {
    const backend = fakeBackend(false);
    renderApp("/login");

    await submitPassword("");

    await screen.findByText("Enter your password.");
    expect(backend.logins).toEqual([]);
  });
});

describe("logged in", () => {
  test.each([
    ["/", "Portfolio"],
    ["/login", "Portfolio"],
    ["/trades", "Trades"],
    ["/connections", "Connections"],
    ["/no-such-page", "Not found"],
  ])("%s shows %s", async (path, title) => {
    fakeBackend(true);

    renderApp(path);

    await heading(title);
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
  });

  test.each([
    ["database down", () => apiError(503, "database_unavailable")],
    ["proxy error page", BAD_GATEWAY],
    ["network failure", OFFLINE],
  ])("%s offers a retry instead of logging out", async (_case, respond) => {
    fakeBackend(true);
    server.use(http.get("*/api/v1/auth/session", respond, { once: true }));
    const { router } = renderApp("/connections");

    await heading("Can't reach the server");
    expect(router.state.location.pathname).toBe("/connections");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await heading("Connections");
  });

  test("a session that ends mid-use asks to log in again", async () => {
    const backend = fakeBackend(true);
    const { queryClient, router } = renderApp("/connections");
    await screen.findByText("System Operational");

    backend.loggedIn = false;
    await queryClient.refetchQueries();

    await screen.findByLabelText("Password");
    expect(router.state.location.search).toEqual({ redirect: "/connections" });
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.state.data),
    ).toEqual([]);

    await submitPassword("again");
    await heading("Connections");
  });

  test.each([
    ["succeeds", null],
    ["finds the session already gone", () => apiError(401, "unauthenticated")],
  ])("log out that %s leaves", async (_case, respond) => {
    const backend = fakeBackend(true);
    if (respond) server.use(http.post("*/api/v1/auth/logout", respond));
    const { queryClient, router } = renderApp("/trades");

    fireEvent.click(await screen.findByRole("button", { name: "Log out" }));
    backend.loggedIn = false;

    await screen.findByLabelText("Password");
    expect(router.state.location.search).toEqual({});
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.state.data),
    ).toEqual([]);

    // Back does not reveal the app.
    router.history.back();
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  test.each([
    ["server error", () => apiError(503, "database_unavailable")],
    ["network failure", OFFLINE],
  ])("a log out that hits a %s keeps you in and says so", async (_case, respond) => {
    fakeBackend(true);
    server.use(http.post("*/api/v1/auth/logout", respond));
    const { router } = renderApp("/trades");

    fireEvent.click(await screen.findByRole("button", { name: "Log out" }));

    await screen.findByText("Couldn't log out. You're still logged in.");
    expect(router.state.location.pathname).toBe("/trades");
  });
});
