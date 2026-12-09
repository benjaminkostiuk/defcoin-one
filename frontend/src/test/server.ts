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
