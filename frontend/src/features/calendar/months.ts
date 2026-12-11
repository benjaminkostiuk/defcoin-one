// A month is "YYYY-MM", compared and counted as text. Nothing here builds a `Date`.

export const MAX_MONTHS = 12;

// The same years the API accepts.
export const MONTH_PATTERN = /^(19|2[0-9])[0-9]{2}-(0[1-9]|1[0-2])$/;

const two = (value: number) => String(value).padStart(2, "0");

/** Months since year 0, so months can be counted and compared. */
export const monthNumber = (month: string) =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

export const monthFromNumber = (number: number) =>
  `${String(Math.floor(number / 12)).padStart(4, "0")}-${two((number % 12) + 1)}`;

/** The months from one to the other, in either order, oldest first. At most 12 are kept. */
export function monthsBetween(a: string, b: string): string[] {
  const first = Math.min(monthNumber(a), monthNumber(b));
  const last = Math.min(Math.max(monthNumber(a), monthNumber(b)), first + MAX_MONTHS - 1);
  return Array.from({ length: last - first + 1 }, (_, step) => monthFromNumber(first + step));
}

/** The months an address asks for. One end alone is one month. */
export function monthsOf({ from_month, to_month }: { from_month?: string; to_month?: string }) {
  const from = from_month ?? to_month;
  const to = to_month ?? from_month;
  return from && to ? monthsBetween(from, to) : [];
}

export const monthOfDay = (day: string) => day.slice(0, 7);
