import { createMemoryHistory } from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { createApp } from "@/createApp";

export function renderApp(path: string) {
  const app = createApp(createMemoryHistory({ initialEntries: [path] }));
  render(app.element);
  return app;
}

export async function submitPassword(password: string) {
  const field = await screen.findByLabelText<HTMLInputElement>("Password");
  fireEvent.input(field, { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  return field;
}

export const heading = (name: string) => screen.findByRole("heading", { name });
