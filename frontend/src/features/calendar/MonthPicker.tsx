import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MAX_MONTHS, monthNumber, monthsBetween } from "@/features/calendar/months";
import { formatMonth, shortMonthName, todayET } from "@/lib/time";

const FIRST_YEAR = 1900;
const LAST_YEAR = 2999;
const NUMBERS = Array.from({ length: 12 }, (_, index) => index + 1);

function label(months: string[]) {
  const [first] = months;
  const last = months.at(-1);
  if (!first || !last) return "Choose months";
  return first === last ? formatMonth(first) : `${formatMonth(first)} – ${formatMonth(last)}`;
}

/** One month, or a run of up to 12 (K-1). The first click shows that month; a second adds the rest. */
export function MonthPicker({
  months,
  onChange,
}: {
  months: string[];
  onChange: (first: string, last: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // The month a range starts from, until its end is clicked.
  const [anchor, setAnchor] = useState<string | null>(null);
  const [year, setYear] = useState(0);

  const click = (month: string) => {
    if (anchor === null) {
      setAnchor(month);
      onChange(month, month);
      return;
    }
    const range = monthsBetween(anchor, month);
    onChange(range[0] ?? month, range.at(-1) ?? month);
    setAnchor(null);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setAnchor(null);
        if (next) setYear(Number((months[0] ?? todayET()).slice(0, 4)));
      }}
    >
      <PopoverTrigger render={<Button variant="outline" size="sm" />}>
        <CalendarDays aria-hidden />
        {label(months)}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <div className="flex items-center justify-between">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous year"
            disabled={year <= FIRST_YEAR}
            onClick={() => setYear(year - 1)}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <span className="font-medium text-sm" aria-live="polite">
            {year}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next year"
            disabled={year >= LAST_YEAR}
            onClick={() => setYear(year + 1)}
          >
            <ChevronRight aria-hidden />
          </Button>
        </div>
        <fieldset className="m-0 grid grid-cols-3 gap-1 border-0 p-0">
          <legend className="sr-only">Months of {year}</legend>
          {NUMBERS.map((number) => {
            const month = `${String(year).padStart(4, "0")}-${String(number).padStart(2, "0")}`;
            const chosen = months.includes(month);
            return (
              <Button
                key={month}
                variant={chosen ? "default" : "ghost"}
                size="sm"
                aria-label={formatMonth(month)}
                aria-pressed={chosen}
                // A range stays within 12 months of where it started.
                disabled={
                  anchor !== null &&
                  Math.abs(monthNumber(month) - monthNumber(anchor)) >= MAX_MONTHS
                }
                onClick={() => click(month)}
              >
                {shortMonthName(number)}
              </Button>
            );
          })}
        </fieldset>
        <p className="text-muted-foreground text-xs">
          {anchor
            ? `Click the last month, up to ${MAX_MONTHS} in all.`
            : `Click a month, then another for a range of up to ${MAX_MONTHS}.`}
        </p>
      </PopoverContent>
    </Popover>
  );
}
