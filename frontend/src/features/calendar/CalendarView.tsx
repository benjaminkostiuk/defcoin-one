import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { readCalendarOptions } from "@/client/@tanstack/react-query.gen";
import { LoadError } from "@/components/LoadError";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { MonthCalendar, type Period } from "@/features/calendar/MonthCalendar";
import { MonthPicker } from "@/features/calendar/MonthPicker";
import { monthsOf } from "@/features/calendar/months";
import { SelectionBar } from "@/features/calendar/SelectionBar";
import type { Unit } from "@/features/calendar/units";
import type { OpenTrade } from "@/features/trades/EditableCell";
import { Filters } from "@/features/trades/Filters";
import type { Preferences } from "@/features/trades/preferences";
import { scopeOf, type TradesSearch } from "@/features/trades/search";

// How wide the months may spread, by how many there are, centered on the page: one month alone,
// two side by side, three or more in rows of three. A month is never narrower than 22rem, so the
// browser fits as many as it can within that, and fewer when the window is narrow.
const WIDTHS = ["max-w-[28rem]", "max-w-[57.5rem]", "max-w-[87rem]"];

const UNITS: { value: Unit; label: string; name: string }[] = [
  { value: "usd", label: "$", name: "Dollars" },
  { value: "r", label: "R", name: "R" },
];

/** Months of days, each with its day's result (K-1 to K-5). */
export function CalendarView({
  search,
  onChange,
  onOpen,
  preferences,
  onPreferences,
}: {
  search: TradesSearch;
  onChange: (change: Partial<TradesSearch>) => void;
  onOpen: OpenTrade;
  preferences: Preferences;
  onPreferences: (change: Partial<Preferences>) => void;
}) {
  const months = monthsOf(search);
  const scope = scopeOf(search);
  const unit = preferences.calendarUnit;
  const calendar = useQuery({
    ...readCalendarOptions({ query: { months, ...scope } }),
    enabled: months.length > 0,
    placeholderData: keepPreviousData,
  });

  // The days clicked: none, the first of a period, or both ends.
  const [picks, setPicks] = useState<string[]>([]);
  const wanted = months.join();
  // Days of other months mean nothing to the new ones.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of months resets it.
  useEffect(() => setPicks([]), [wanted]);
  const pick = (day: string) => setPicks(picks.length === 1 ? [...picks, day] : [day]);
  // Days are "YYYY-MM-DD", so sorting them as text puts them in order.
  const sorted = [...picks].sort();
  const [first, last] = [sorted[0], sorted.at(-1)];
  const period: Period | null = first && last ? { from: first, to: last } : null;

  const body = () => {
    if (months.length === 0) {
      return <p className="text-muted-foreground">Choose the months to show.</p>;
    }
    if (calendar.isPending) {
      return (
        <div role="status" aria-label="Loading the calendar">
          <Skeleton className="h-96" />
        </div>
      );
    }
    if (!calendar.data) {
      return (
        <LoadError message="Couldn't load the calendar." onRetry={() => void calendar.refetch()} />
      );
    }
    return (
      <div
        aria-busy={calendar.isPlaceholderData}
        className={cn(
          "mx-auto grid w-full grid-cols-[repeat(auto-fit,minmax(22rem,1fr))] gap-6",
          WIDTHS[Math.min(calendar.data.months.length, WIDTHS.length) - 1],
          calendar.isPlaceholderData && "opacity-60",
        )}
      >
        {calendar.data.months.map((month) => (
          <MonthCalendar
            key={month.month}
            month={month}
            unit={unit}
            scope={scope}
            dateStyle={preferences.dateStyle}
            period={period}
            onPick={pick}
          />
        ))}
      </div>
    );
  };

  return (
    // Escape lets go of the days picked, but only when the focus is in here.
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys are a shortcut for the Clear button.
    <div
      className="flex flex-col gap-4"
      onKeyDown={(event) => {
        if (event.key === "Escape" && picks.length > 0) setPicks([]);
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <MonthPicker
          months={months}
          onChange={(from_month, to_month) => onChange({ from_month, to_month })}
        />
        <ToggleGroup
          variant="outline"
          size="sm"
          spacing={0}
          aria-label="Show days in"
          value={[unit]}
          onValueChange={([next]) => {
            if (next === "usd" || next === "r") onPreferences({ calendarUnit: next });
          }}
        >
          {UNITS.map(({ value, label, name }) => (
            <ToggleGroupItem key={value} value={value} aria-label={name}>
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <Filters
        search={search}
        dateStyle={preferences.dateStyle}
        dates={false}
        onChange={onChange}
      />
      {body()}
      {period && months.length > 0 && (
        <SelectionBar
          period={period}
          waiting={picks.length === 1}
          scope={scope}
          dateStyle={preferences.dateStyle}
          onOpen={onOpen}
          onClear={() => setPicks([])}
        />
      )}
    </div>
  );
}
