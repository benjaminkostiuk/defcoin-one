import { expect, test } from "vitest";
import { safeRedirect } from "@/features/auth/safeRedirect";

test.each([
  ["/connections", "/connections"],
  ["/trades?view=calendar#today", "/trades?view=calendar#today"],
  [undefined, "/portfolio"],
  ["", "/portfolio"],
  ["connections", "/portfolio"],
  ["https://evil.example/trades", "/portfolio"],
  ["javascript:alert(1)", "/portfolio"],
  ["//evil.example", "/portfolio"],
  ["/\\evil.example", "/portfolio"],
  ["/\t/evil.example", "/portfolio"],
  ["/.//evil.example", "/portfolio"],
  ["/login", "/portfolio"],
  ["/login?redirect=/trades", "/portfolio"],
])("redirect target %j goes to %j", (target, expected) => {
  expect(safeRedirect(target)).toBe(expected);
});
