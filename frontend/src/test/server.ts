import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";

export const server = setupServer();

export const apiError = (status: number, code: string, headers?: Record<string, string>) =>
  HttpResponse.json({ error: { code, message: code, fields: null } }, { status, headers });

const SESSION = { method: "session", expires_at: "2030-01-01T00:00:00Z" };

/** A small stand-in for the auth endpoints. `loggedIn` plays the part of the cookie. */
export function fakeBackend(
  loggedIn: boolean,
  databaseStatus: "ok" | "error" = "ok",
  imageStatus: "ok" | "error" = "ok",
) {
  const state = { loggedIn, logins: [] as unknown[] };
  const signedIn = (body: () => Response) => () =>
    state.loggedIn ? body() : apiError(401, "unauthenticated");

  server.use(
    http.get(
      "*/api/v1/auth/session",
      signedIn(() => HttpResponse.json(SESSION)),
    ),
    http.get(
      "*/api/v1/status",
      signedIn(() =>
        HttpResponse.json({
          status: databaseStatus === "ok" && imageStatus === "ok" ? "ok" : "degraded",
          environment: "development",
          uptime_seconds: 1,
          database: { status: databaseStatus, latency_ms: null },
          image_storage: { status: imageStatus, latency_ms: null },
        }),
      ),
    ),
    // No trades unless a test says otherwise.
    http.get(
      "*/api/v1/trades",
      signedIn(() => HttpResponse.json({ items: [], total: 0, page: 1, page_size: 50 })),
    ),
    http.get(
      "*/api/v1/trades/unrealized",
      signedIn(() => HttpResponse.json({ items: [] })),
    ),
    http.get(
      "*/api/v1/trades/summary",
      signedIn(() =>
        HttpResponse.json({
          count: 0,
          net_pnl: null,
          wins: 0,
          losses: 0,
          breakevens: 0,
          win_rate_pct: null,
          total_r: null,
          missing_r: 0,
        }),
      ),
    ),
    // No closed trades unless a test says otherwise.
    http.get(
      "*/api/v1/portfolio/pnl",
      signedIn(() =>
        HttpResponse.json({
          range: "30d",
          from_date: "2026-01-01",
          to_date: "2026-01-02",
          starting_pnl: "0",
          ending_pnl: "0",
          change_pnl: "0",
          trades: 0,
          points: [
            { date: "2026-01-01", net_pnl: "0", cumulative_pnl: "0" },
            { date: "2026-01-02", net_pnl: "0", cumulative_pnl: "0" },
          ],
        }),
      ),
    ),
    http.get(
      "*/api/v1/instruments",
      signedIn(() => HttpResponse.json({ items: [] })),
    ),
    http.get(
      "*/api/v1/strategies",
      signedIn(() => HttpResponse.json({ items: [] })),
    ),
    // No connections unless a test says otherwise.
    http.get(
      "*/api/v1/connections",
      signedIn(() => HttpResponse.json({ items: [] })),
    ),
    http.get(
      "*/api/v1/exchanges",
      signedIn(() => HttpResponse.json({ items: [] })),
    ),
    http.post("*/api/v1/auth/login", async ({ request }) => {
      state.logins.push(await request.json());
      state.loggedIn = true;
      return HttpResponse.json(SESSION);
    }),
    http.post(
      "*/api/v1/auth/logout",
      signedIn(() => {
        state.loggedIn = false;
        return new HttpResponse(null, { status: 204 });
      }),
    ),
  );
  return state;
}
