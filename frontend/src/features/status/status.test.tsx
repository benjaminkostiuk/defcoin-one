import { screen } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import { renderApp } from "@/test/renderApp";
import { apiError, fakeBackend, server } from "@/test/server";

test.each([
  ["ok", "ok", "Server and database OK", false],
  ["error", "ok", "Database unavailable", true],
  // The database is not to blame when only image storage is down.
  ["ok", "error", "Server and database OK", false],
] as const)("database %s, images %s reads %j", async (database, images, label, banner) => {
  fakeBackend(true, database, images);

  renderApp("/trades");

  await screen.findByText(label);
  expect(screen.queryByRole("alert") !== null).toBe(banner);
});

test("a failed status check raises the banner", async () => {
  fakeBackend(true);
  server.use(http.get("*/api/v1/status", () => apiError(500, "internal_error")));

  renderApp("/trades");

  const banner = await screen.findByRole("alert", {}, { timeout: 3000 });
  expect(banner.textContent).toContain("Can't reach the server or database");
});
