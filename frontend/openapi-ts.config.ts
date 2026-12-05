import { defineConfig } from "@hey-api/openapi-ts";

// The backend owns openapi.json: `uv run python -m app.cli export-openapi`.
export default defineConfig({
  input: "./openapi.json",
  output: "./src/client",
  plugins: [
    "@hey-api/client-fetch",
    "@hey-api/typescript",
    "@hey-api/sdk",
    "@tanstack/react-query",
  ],
});
