import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from "react";
import type { DayButton } from "react-day-picker";
import { listTradesOptions } from "@/client/@tanstack/react-query.gen";
import type { CalendarDay, CalendarMonth } from "@/client/types.gen";
import { Calendar } from "@/components/ui/calendar";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Skeleton } from "@/components/ui/skeleton";
import { TradesTable } from "@/features/calendar/TradesTable";
import { amountOf, formatUnit, signColor, type Unit } from "@/features/calendar/units";
import type { scopeOf } from "@/features/trades/search";
import { OUTCOMES } from "@/features/trades/tags";
import { useMasked } from "@/lib/mask";
import { type DateStyle, dateToDay, dayToDate, formatDay, formatMonth, todayET } from "@/lib/time";

export type Scope = ReturnType<typeof scopeOf>;
export type Period = { from: string; to: string };

type Cells = {
  days: Map<string, CalendarDay>;
  unit: Unit;
  scope: Scope;
  dateStyle: DateStyle;
  period: Period | null;
};

const Context = createContext<Cells | null>(null);

// How many of a day's trades the hover card lists.
const LISTED = 8;

function Outcomes({ day }: { day: CalendarDay }) {
  const { wins, losses, breakevens } = day;
  return (
    <span>
      <span className={OUTCOMES.win.text}>
        {wins} {wins === 1 ? "win" : "wins"}
      </span>
      {" · "}
      <span className={OUTCOMES.loss.text}>
        {losses} {losses === 1 ? "loss" : "losses"}
      </span>
      {" · "}
      <span className={OUTCOMES.breakeven.text}>{breakevens} break-even</span>
    </span>
  );
}

/** What happened on a day: its totals at once, then its trades as they arrive. */
function DayDetails({ date, day }: { date: string; day: CalendarDay }) {
  const cells = useContext(Context);
  const masked = useMasked();
  const trades = useQuery({
    ...listTradesOptions({
      query: {
        ...cells?.scope,
        status: "closed",
        from_date: date,
        to_date: date,
        sort: "closed_at",
        order: "asc",
        page_size: 100,
      },
    }),
    enabled: cells !== null,
  });
  const items = trades.data?.items ?? [];

  return (
    <div className="flex flex-col gap-2 text-xs tabular-nums">
      <div>
        <p className="font-semibold text-sm">{formatDay(date, cells?.dateStyle ?? "numeric")}</p>
        <p className="text-muted-foreground">
          {day.trades} {day.trades === 1 ? "trade" : "trades"} · <Outcomes day={day} />
        </p>
      </div>
      <p>
        <span className={signColor(day.net_pnl)}>{formatUnit(day.net_pnl, "usd", { masked })}</span>
        {" · "}
        <span className={signColor(day.r)}>{formatUnit(day.r, "r")}</span>
        {day.missing_r > 0 && (
          <span className="text-muted-foreground"> ({day.missing_r} without R)</span>
        )}
      </p>
      {trades.isPending && <Skeleton className="h-8" />}
      {trades.isError && <p className="text-muted-foreground">Couldn't load these trades.</p>}
      {items.length > 0 && (
        <div className="flex flex-col gap-1 border-t pt-1">
          <TradesTable label="Trades" trades={items.slice(0, LISTED)} />
          {trades.data && trades.data.total > LISTED && (
            <p className="px-2 text-muted-foreground">+{trades.data.total - LISTED} more</p>
          )}
        </div>
      )}
    </div>
  );
}

// Type scales with the month's width, and long amounts get less, so they stay inside the circle.
// Never below 7px.
const fontFor = (text: string) => {
  if (text.length <= 7) return "text-[length:max(7px,2.4cqw)]";
  return text.length <= 9 ? "text-[length:max(7px,2cqw)]" : "text-[length:max(7px,1.7cqw)]";
};

/** A day's result as a colored circle. The sign says the same as the color. */
function Bubble({ day, unit }: { day: CalendarDay; unit: Unit }) {
  const masked = useMasked();
  const outcome = unit === "usd" ? day.net_pnl_outcome : day.r_outcome;
  // R covers only some of the day's trades.
  const partial = unit === "r" && day.missing_r > 0 && day.missing_r < day.trades;
  // Whole dollars and one place of R: a circle has little room.
  const text = formatUnit(amountOf(day, unit), unit, { short: true, masked });
  return (
    <span
      className={cn(
        "relative flex aspect-square w-[70%] flex-col items-center justify-center gap-0.5 rounded-full text-center font-medium leading-none",
        fontFor(text),
        outcome ? OUTCOMES[outcome].tag : "bg-muted text-muted-foreground",
      )}
    >
      {text}
      {partial && (
        <abbr
          title={`${day.missing_r} of ${day.trades} trades have no R`}
          className="absolute -top-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full bg-foreground text-[9px] text-background no-underline"
        >
          !
        </abbr>
      )}
    </span>
  );
}

function summary(day: CalendarDay, unit: Unit, masked: boolean) {
  const trades = `${day.trades} ${day.trades === 1 ? "trade" : "trades"}`;
  const outcome = unit === "usd" ? day.net_pnl_outcome : day.r_outcome;
  const result = outcome ? `, ${OUTCOMES[outcome].label.toLowerCase()}` : "";
  return `${trades}, ${formatUnit(amountOf(day, unit), unit, { masked })}${result}`;
}

function DayCell({
  day,
  modifiers,
  children,
  className,
  ...props
}: ComponentProps<typeof DayButton>) {
  const cells = useContext(Context);
  const masked = useMasked();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  const date = dateToDay(day.date);
  const data = cells?.days.get(date);
  const period = cells?.period;
  const picked = period ? date >= period.from && date <= period.to : false;
  const edge = period ? date === period.from || date === period.to : false;

  const button = (
    <button
      {...props}
      ref={ref}
      type="button"
      data-picked={picked}
      data-edge={edge}
      aria-label={
        data && cells
          ? `${props["aria-label"]}: ${summary(data, cells.unit, masked)}`
          : props["aria-label"]
      }
      className={cn(
        "relative flex size-full min-w-0 items-center justify-center rounded-md outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[picked=true]:bg-muted data-[edge=true]:ring-2 data-[edge=true]:ring-primary",
        modifiers.today && "font-semibold",
        className,
      )}
    >
      <span className="absolute top-1 left-1.5 z-10 text-[10px] text-muted-foreground leading-none">
        {children}
      </span>
      {data && cells && <Bubble day={data} unit={cells.unit} />}
    </button>
  );
  if (!data) return button;
  return (
    <HoverCard>
      <HoverCardTrigger delay={250} closeDelay={80} render={button} />
      <HoverCardContent side="top" className="w-[34rem]">
        <DayDetails date={date} day={data} />
      </HoverCardContent>
    </HoverCard>
  );
}

/** One month: its total, and a day for each of its dates, Sunday first (K-1, K-2, K-5). */
export function MonthCalendar({
  month,
  unit,
  scope,
  dateStyle,
  period,
  onPick,
}: {
  month: CalendarMonth;
  unit: Unit;
  scope: Scope;
  dateStyle: DateStyle;
  period: Period | null;
  onPick: (day: string) => void;
}) {
  const { totals } = month;
  const masked = useMasked();
  const value = amountOf(totals, unit);
  const cells: Cells = {
    days: new Map(month.days.map((day) => [day.date, day])),
    unit,
    scope,
    dateStyle,
    period,
  };
  const heading: ReactNode = formatMonth(month.month);
  return (
    <section aria-label={formatMonth(month.month)} className="@container flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 px-2">
        <h3 className="font-semibold text-lg">{heading}</h3>
        <p className="text-sm tabular-nums">
          <span className={cn("font-semibold", signColor(value))}>
            {formatUnit(value, unit, { masked })}
          </span>
          <span className="text-muted-foreground">
            {" · "}
            {totals.trades} {totals.trades === 1 ? "trade" : "trades"}
            {unit === "r" && totals.missing_r > 0 && `, ${totals.missing_r} without R`}
          </span>
        </p>
      </div>
      <Context value={cells}>
        <Calendar
          month={dayToDate(`${month.month}-01`)}
          today={dayToDate(todayET())}
          hideNavigation
          showOutsideDays={false}
          weekStartsOn={0}
          className="w-full rounded-lg border [--cell-size:--spacing(14)]"
          classNames={{ root: "w-full", month_caption: "sr-only" }}
          components={{ DayButton: DayCell }}
          onDayClick={(date) => onPick(dateToDay(date))}
        />
      </Context>
    </section>
  );
}
