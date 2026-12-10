// All times are shown in New York time, never the computer's own (N-1).
const EASTERN = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** An API timestamp as "YYYY-MM-DD HH:mm:ss" in ET. Label it ET where it is shown. */
export function formatDateTimeET(timestamp: string): string {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const { type, value } of EASTERN.formatToParts(new Date(timestamp))) parts[type] = value;
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}
