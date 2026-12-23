// All times are shown in New York time, never the computer's own (N-1).
const ZONE = "America/New_York";

export const DATE_STYLES = ["numeric", "weekday", "weekday-12h"] as const;
export type DateStyle = (typeof DATE_STYLES)[number];

type Parts = Partial<Record<Intl.DateTimeFormatPartTypes, string>>;

function partsOf(formatter: Intl.DateTimeFormat, date: Date): Parts {
  const parts: Parts = {};
  for (const { type, value } of formatter.formatToParts(date)) parts[type] = value;
  return parts;
}

const NUMERIC = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const NAMED = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONE,
  weekday: "short",
  year: "numeric",
  month: "short",
  day: "numeric",
});

/** An API timestamp as "YYYY-MM-DD HH:mm:ss" in ET. Label it ET where it is shown. */
export function formatDateTimeET(timestamp: string): string {
  const parts = partsOf(NUMERIC, new Date(timestamp));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

// Midnight and noon are both 12.
const twelveHour = (hour: number, minute: string | undefined) =>
  `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;

/** To the minute: "2026-05-04 14:30", "Mon, May 4 2026, 14:30" or "Mon, May 4 2026, 2:30 PM". */
export function formatTradeTimeET(timestamp: string, style: DateStyle): string {
  if (style === "numeric") return formatDateTimeET(timestamp).slice(0, 16);
  const date = new Date(timestamp);
  const { weekday, month, day, year } = partsOf(NAMED, date);
  const { hour, minute } = partsOf(NUMERIC, date);
  const time = style === "weekday-12h" ? twelveHour(Number(hour), minute) : `${hour}:${minute}`;
  return `${weekday}, ${month} ${day} ${year}, ${time}`;
}

/** Today in ET, as "YYYY-MM-DD". */
export function todayET(now = new Date()): string {
  const parts = partsOf(NUMERIC, now);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// A calendar day is a "YYYY-MM-DD" string. The date picker wants a `Date`, so these two carry
// the same year, month and day through the computer's own zone without ever shifting them.
// `new Date("2026-05-04")` would not: it is read as UTC.
export function dayToDate(day: string): Date {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
}

export function dateToDay(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The Sunday to Saturday around a calendar day. */
export function weekOf(day: string): { from: string; to: string } {
  const date = dayToDate(day);
  const sunday = date.getDate() - date.getDay();
  const nth = (n: number) => dateToDay(new Date(date.getFullYear(), date.getMonth(), n));
  return { from: nth(sunday), to: nth(sunday + 6) };
}

/** The first to the last day of a calendar day's month. */
export function monthOf(day: string): { from: string; to: string } {
  const date = dayToDate(day);
  const [year, month] = [date.getFullYear(), date.getMonth()];
  // Day 0 of the next month is the last day of this one.
  return { from: dateToDay(new Date(year, month, 1)), to: dateToDay(new Date(year, month + 1, 0)) };
}

/** The given number of days that end on a calendar day, that day included. */
export function lastDays(day: string, count: number): { from: string; to: string } {
  const date = dayToDate(day);
  date.setDate(date.getDate() - count + 1);
  return { from: dateToDay(date), to: day };
}

const CALENDAR_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  year: "numeric",
  month: "short",
  day: "numeric",
});

/** A calendar day in the chosen style. */
export function formatDay(day: string, style: DateStyle): string {
  if (style === "numeric") return day;
  // Noon UTC, read back in UTC, is the same day everywhere.
  const { weekday, month, day: date, year } = partsOf(CALENDAR_DAY, new Date(`${day}T12:00:00Z`));
  return `${weekday}, ${month} ${date} ${year}`;
}

const AXIS_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
});
const AXIS_DAY_YEAR = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** A calendar day short enough for an axis: "Dec 23", or "Dec 23, 2026" with the year. */
export function formatAxisDay(day: string, { year = false } = {}): string {
  return (year ? AXIS_DAY_YEAR : AXIS_DAY).format(new Date(`${day}T12:00:00Z`));
}

const MONTH_YEAR = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});

const SHORT_MONTH = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" });

/** A "YYYY-MM" month as "January 2026". */
export function formatMonth(month: string): string {
  return MONTH_YEAR.format(new Date(`${month}-01T12:00:00Z`));
}

/** "Jan", for month 1 to 12. */
export function shortMonthName(month: number): string {
  return SHORT_MONTH.format(new Date(Date.UTC(2000, month - 1, 1, 12)));
}

/** The two largest units, such as "2d 3h" or "5m 12s". */
export function formatDuration(seconds: number): string {
  const units = [
    ["d", Math.floor(seconds / 86_400)],
    ["h", Math.floor(seconds / 3_600) % 24],
    ["m", Math.floor(seconds / 60) % 60],
    ["s", seconds % 60],
  ] as const;
  const first = units.findIndex(([, amount]) => amount > 0);
  if (first === -1) return "0s";
  return units
    .slice(first, first + 2)
    .filter(([, amount]) => amount > 0)
    .map(([unit, amount]) => `${amount}${unit}`)
    .join(" ");
}

/** How much of a time an axis tick shows, from the coarsest to the finest. */
export type TickKind = "year" | "month" | "day" | "time" | "seconds";

const CHART_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONE,
  month: "short",
  day: "numeric",
});
const CHART_MONTH = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, month: "short" });
const CHART_YEAR = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, year: "numeric" });
const UTC_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  year: "numeric",
  month: "short",
  day: "numeric",
});

const UTC_DAY_SHORT = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
});
const UTC_MONTH = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" });
const UTC_YEAR = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric" });

/**
 * An axis tick for a chart time in Unix seconds, in ET. Daily candles open at midnight UTC,
 * the evening before in ET, so their dates are read in UTC.
 */
export function formatTickET(seconds: number, kind: TickKind, { daily = false } = {}): string {
  const date = new Date(seconds * 1000);
  if (kind === "year") return (daily ? UTC_YEAR : CHART_YEAR).format(date);
  if (kind === "month") return (daily ? UTC_MONTH : CHART_MONTH).format(date);
  if (kind === "day") return (daily ? UTC_DAY_SHORT : CHART_DAY).format(date);
  const { hour, minute, second } = partsOf(NUMERIC, date);
  return kind === "time" ? `${hour}:${minute}` : `${hour}:${minute}:${second}`;
}

/**
 * The crosshair time for a chart time in Unix seconds, in ET. A daily candle opens at midnight
 * UTC, which is the evening before in ET, so it is named by its UTC day.
 */
export function formatChartTimeET(seconds: number, { daily = false } = {}): string {
  const date = new Date(seconds * 1000);
  if (daily) {
    const { weekday, month, day, year } = partsOf(UTC_DAY, date);
    return `${weekday}, ${month} ${day} ${year}`;
  }
  return formatDateTimeET(date.toISOString()).slice(0, 16);
}

/** "14:30" for a time today in ET, and "2026-05-04 14:30" for an earlier day. */
export function formatClockET(timestamp: string, now = new Date()): string {
  const [day = "", time = ""] = formatDateTimeET(timestamp).split(" ");
  const clock = time.slice(0, 5);
  return day === todayET(now) ? clock : `${day} ${clock}`;
}
