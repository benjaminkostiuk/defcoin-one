import { useQuery } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  listConnectionsOptions,
  listInstrumentsOptions,
  listStrategiesOptions,
} from "@/client/@tanstack/react-query.gen";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AssetIcon } from "@/features/trades/AssetIcon";
import {
  hasFilters,
  hasScope,
  NO_FILTERS,
  NO_SCOPE,
  type TradesSearch,
} from "@/features/trades/search";
import { MarketTag, OUTCOMES } from "@/features/trades/tags";
import {
  type DateStyle,
  dateToDay,
  dayToDate,
  formatDay,
  lastDays,
  monthOf,
  todayET,
  weekOf,
} from "@/lib/time";

type Option = { value: string; label: ReactNode };

const ANY = "any";

function FilterSelect({
  label,
  any,
  value,
  options,
  onChange,
}: {
  label: string;
  /** What choosing nothing is called. */
  any: string;
  value: string | undefined;
  options: Option[];
  onChange: (value: string | undefined) => void;
}) {
  const items: Option[] = [{ value: ANY, label: any }, ...options];
  // An address can name something that is gone, or that hasn't loaded yet.
  if (value && !items.some((item) => item.value === value)) {
    items.push({ value, label: "Unknown" });
  }
  return (
    <Select
      items={items}
      value={value ?? ANY}
      onValueChange={(next) => onChange(next === ANY || next === null ? undefined : next)}
    >
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function dateLabel(from: string | undefined, to: string | undefined, style: DateStyle) {
  if (from && to) {
    const start = formatDay(from, style);
    return from === to ? start : `${start} – ${formatDay(to, style)}`;
  }
  if (from) return `From ${formatDay(from, style)}`;
  if (to) return `Until ${formatDay(to, style)}`;
  return "Any date";
}

// One row of buttons each. Every range is worked out from today in ET.
const QUICK_RANGES = [
  [
    { label: "This week", rangeOf: weekOf },
    { label: "This month", rangeOf: monthOf },
  ],
  [7, 30, 90].map((count) => ({
    label: `${count}d`,
    rangeOf: (day: string) => lastDays(day, count),
  })),
];

type Dates = {
  from: string | undefined;
  to: string | undefined;
  onChange: (change: Pick<TradesSearch, "from_date" | "to_date">) => void;
};

/** What the date button opens. It is drawn anew each time, so it starts at the chosen days. */
function DatePanel({ from, to, onChange }: Dates) {
  const today = dayToDate(todayET());
  const selected =
    from || to
      ? { from: from ? dayToDate(from) : undefined, to: to ? dayToDate(to) : undefined }
      : undefined;
  const [month, setMonth] = useState(selected?.from ?? selected?.to ?? today);
  return (
    <>
      <Calendar
        mode="range"
        // A click on a finished range starts the next one.
        resetOnSelect
        today={today}
        month={month}
        onMonthChange={setMonth}
        selected={selected}
        onSelect={(range) =>
          onChange({
            from_date: range?.from && dateToDay(range.from),
            to_date: range?.to && dateToDay(range.to),
          })
        }
      />
      {QUICK_RANGES.map((row) => (
        <div key={row[0]?.label} className="grid auto-cols-fr grid-flow-col gap-2">
          {row.map(({ label, rangeOf }) => (
            <Button
              key={label}
              variant="outline"
              size="sm"
              onClick={() => {
                const range = rangeOf(todayET());
                onChange({ from_date: range.from, to_date: range.to });
                setMonth(today);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      ))}
      <div className="flex items-center justify-between gap-4">
        <p className="text-muted-foreground text-xs">Days are in ET.</p>
        <Button
          variant="ghost"
          size="sm"
          disabled={!selected}
          onClick={() => onChange({ from_date: undefined, to_date: undefined })}
        >
          Clear dates
        </Button>
      </div>
    </>
  );
}

/** A range of ET days, both included (L-5, N-1). */
function DateRange({ style, ...dates }: Dates & { style: DateStyle }) {
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" />}>
        <CalendarDays aria-hidden />
        {dateLabel(dates.from, dates.to, style)}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto">
        <DatePanel {...dates} />
      </PopoverContent>
    </Popover>
  );
}

export function Filters({
  search,
  dateStyle,
  dates = true,
  onChange,
}: {
  search: TradesSearch;
  dateStyle: DateStyle;
  /** Whether to offer the date range. Left out where something else chooses the dates. */
  dates?: boolean;
  onChange: (change: Partial<TradesSearch>) => void;
}) {
  // If one of these doesn't load, its filter offers nothing; the trades still show.
  const instruments = useQuery(listInstrumentsOptions());
  const strategies = useQuery(listStrategiesOptions());
  const connections = useQuery(listConnectionsOptions());

  return (
    <fieldset className="flex flex-wrap items-center gap-2">
      <legend className="sr-only">{dates ? "Filter past trades" : "Filter trades"}</legend>
      {dates && (
        <>
          <DateRange
            from={search.from_date}
            to={search.to_date}
            style={dateStyle}
            onChange={onChange}
          />
          <FilterSelect
            label="Which date"
            any="Close date"
            value={search.date_field}
            options={[{ value: "opened", label: "Open date" }]}
            onChange={(value) => onChange({ date_field: value === "opened" ? value : undefined })}
          />
        </>
      )}
      <FilterSelect
        label="Asset"
        any="All assets"
        value={search.instrument_id}
        options={(instruments.data?.items ?? []).map((instrument) => ({
          value: instrument.id,
          label: (
            <span className="flex items-center gap-1.5">
              <AssetIcon instrument={instrument} />
              {instrument.base_asset}
              <MarketTag contractType={instrument.contract_type} />
            </span>
          ),
        }))}
        onChange={(value) => onChange({ instrument_id: value })}
      />
      <FilterSelect
        label="Direction"
        any="Long and short"
        value={search.direction}
        options={[
          { value: "long", label: "Long" },
          { value: "short", label: "Short" },
        ]}
        onChange={(value) => onChange({ direction: value as TradesSearch["direction"] })}
      />
      <FilterSelect
        label="Outcome"
        any="Any outcome"
        value={search.outcome}
        options={Object.entries(OUTCOMES).map(([value, { label }]) => ({ value, label }))}
        onChange={(value) => onChange({ outcome: value as TradesSearch["outcome"] })}
      />
      <FilterSelect
        label="Strategy"
        any="All strategies"
        value={search.strategy}
        options={(strategies.data?.items ?? []).map((name) => ({ value: name, label: name }))}
        onChange={(value) => onChange({ strategy: value })}
      />
      <FilterSelect
        label="Connection"
        any="All connections"
        value={search.connection_id}
        options={(connections.data?.items ?? []).map(({ id, nickname }) => ({
          value: id,
          label: nickname,
        }))}
        onChange={(value) => onChange({ connection_id: value })}
      />
      {(dates ? hasFilters(search) : hasScope(search)) && (
        <Button variant="ghost" size="sm" onClick={() => onChange(dates ? NO_FILTERS : NO_SCOPE)}>
          Clear filters
        </Button>
      )}
    </fieldset>
  );
}
