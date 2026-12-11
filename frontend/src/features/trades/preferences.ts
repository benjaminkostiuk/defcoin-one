import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS, type TableKind } from "@/features/trades/columns";
import { DATE_STYLES } from "@/lib/time";
import { z } from "@/lib/zod";

// How this browser likes to see the tables. Nothing here comes from your trades.
export const PREFERENCES_KEY = "trades.preferences";

const columns = (kind: TableKind) => {
  const defaults = DEFAULT_SETTINGS[kind];
  return z
    .object({
      order: z.array(z.string()).catch(defaults.order),
      hidden: z.array(z.string()).catch(defaults.hidden),
    })
    .catch(defaults);
};

const schema = z.object({
  open: columns("open"),
  past: columns("past"),
  dateStyle: z.enum(DATE_STYLES).catch("numeric"),
  // What the calendar's days show.
  calendarUnit: z.enum(["usd", "r"]).catch("usd"),
});

export type Preferences = z.infer<typeof schema>;

function load(): Preferences {
  try {
    return schema.parse(JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}"));
  } catch {
    // Storage that is blocked, or holds something else, means the defaults.
    return schema.parse({});
  }
}

export function usePreferences() {
  const [preferences, setPreferences] = useState(load);

  useEffect(() => {
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
    } catch {
      // The choice still holds until the page is closed.
    }
  }, [preferences]);

  const update = (change: Partial<Preferences>) =>
    setPreferences((previous) => ({ ...previous, ...change }));

  return [preferences, update] as const;
}
