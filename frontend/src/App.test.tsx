import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "@/App";

test("shows the greeting and counts clicks", () => {
  render(<App />);
  expect(screen.getByRole("heading").textContent).toBe("Hello, DefCoin One");

  fireEvent.click(screen.getByRole("button", { name: "Clicked 0 times" }));
  expect(screen.getByRole("button").textContent).toBe("Clicked 1 times");
});
