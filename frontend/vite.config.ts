import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `pnpm preview` sends the production headers, so a Content-Security-Policy problem shows here.
const vercel: { headers: { headers: { key: string; value: string }[] }[] } = JSON.parse(
  readFileSync(new URL("./vercel.json", import.meta.url), "utf8"),
);
const productionHeaders = Object.fromEntries(
  vercel.headers.flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    // Mirrors the Vercel rewrite, so the app always calls relative /api paths.
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
  preview: { headers: productionHeaders },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    // Longer than Testing Library's own wait, so a missing element is reported as such.
    testTimeout: 20_000,
  },
});
