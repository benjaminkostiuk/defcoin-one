import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "@/test/server";

// jsdom has neither; the sidebar asks for one and the router calls the other.
window.matchMedia = (query: string) =>
  ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList;
window.scrollTo = () => {};

// The first render in a file can take several seconds when every file runs at once.
configure({ asyncUtilTimeout: 8000 });

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
// Testing Library only cleans up by itself when Vitest globals are on.
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());
