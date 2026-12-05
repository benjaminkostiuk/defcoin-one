import { expect, test } from "vitest";
import { safeRedirect } from "@/features/auth/safeRedirect";

test.each([
  ["/connections", "/connections"],
  ["/trades?view=calendar#today", "/trades?view=calendar#today"],
  [undefined, "/trades"],
  ["", "/trades"],
  ["connections", "/trades"],
  ["https://evil.example/trades", "/trades"],
  ["javascript:alert(1)", "/trades"],
  ["//evil.example", "/trades"],
  ["/\\evil.example", "/trades"],
  ["/\t/evil.example", "/trades"],
  ["/.//evil.example", "/trades"],
  ["/login", "/trades"],
  ["/login?redirect=/trades", "/trades"],
])("redirect target %j goes to %j", (target, expected) => {
  expect(safeRedirect(target)).toBe(expected);
});
