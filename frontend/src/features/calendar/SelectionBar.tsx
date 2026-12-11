import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { listTradesOptions, readTradeSummaryOptions } from "@/client/@tanstack/react-query.gen";
import { LoadError } from "@/components/LoadError";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Period, Scope } from "@/features/calendar/MonthCalendar";
import { TradeLine } from "@/features/calendar/TradeLine";
import type { OpenTrade } from "@/features/trades/EditableCell";
import { Totals } from "@/features/trades/Totals";
import { type DateStyle, formatDay, formatTradeTimeET } from "@/lib/time";

const PAGE = 100;

/** The trades of the period, a page at a time. Each opens its drawer. */
function PeriodTrades({
  period,
  scope,
  dateStyle,
  onOpen,
}: {
  period: Period;
  scope: Scope;
  dateStyle: DateStyle;
  onOpen: OpenTrade;
}) {
  const [page, setPage] = useState(1);
  const trades = useQuery({
    ...listTradesOptions({
      query: {
        ...scope,
        status: "closed",
        from_date: period.from,
        to_date: period.to,
        sort: "closed_at",
        order: "asc",
        page,
        page_size: PAGE,
      },
    }),
  });
  if (trades.isPending) return <Skeleton className="h-16" />;
  if (!trades.data) {
    return (
      <LoadError message="Couldn't load these trades." onRetry={() => void trades.refetch()} />
    );
  }
  const { items, total } = trades.data;
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="Trades in this period" className="max-h-64 overflow-y-auto rounded-md border">
        {items.map((trade) => (
          <li key={trade.id} className="border-b last:border-b-0">
            <button
              type="button"
              className="flex w-full items-center gap-3 px-3 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              onClick={() => onOpen(trade.id)}
            >
              <span className="w-40 shrink-0 text-muted-foreground text-xs tabular-nums">
                {trade.closed_at ? formatTradeTimeET(trade.closed_at, dateStyle) : "—"}
              </span>
              <span className="min-w-0 flex-1">
                <TradeLine trade={trade} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {total > PAGE && (
        <div className="flex items-center justify-between text-sm">
          <p className="text-muted-foreground">
            Trades {(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} of {total}
          </p>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={page * PAGE >= total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What the days picked add up to, with the same totals as the list (K-4). */
export function SelectionBar({
  period,
  waiting,
  scope,
  dateStyle,
  onOpen,
  onClear,
}: {
  period: Period;
  /** Whether a second day would end the period. */
  waiting: boolean;
  scope: Scope;
  dateStyle: DateStyle;
  onOpen: OpenTrade;
  onClear: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const summary = useQuery({
    ...readTradeSummaryOptions({
      query: { ...scope, from_date: period.from, to_date: period.to },
    }),
  });
  const label =
    period.from === period.to
      ? formatDay(period.from, dateStyle)
      : `${formatDay(period.from, dateStyle)} – ${formatDay(period.to, dateStyle)}`;
  const count = summary.data?.count ?? 0;

  return (
    <section
      aria-label="Selected period"
      className="sticky bottom-4 z-20 flex flex-col gap-3 rounded-lg border bg-background p-4 shadow-lg"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-semibold">{label}</h3>
          <p className="text-muted-foreground text-xs">
            {waiting ? "Click another day to total a period." : "Click a day to start again."} Days
            are in ET.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-expanded={expanded}
            disabled={count === 0}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Hide trades" : `Show ${count} ${count === 1 ? "trade" : "trades"}`}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClear}>
            Clear
          </Button>
        </div>
      </div>
      {summary.data && <Totals summary={summary.data} />}
      {summary.isPending && <Skeleton className="h-10" />}
      {summary.isError && (
        <LoadError message="Couldn't load the totals." onRetry={() => void summary.refetch()} />
      )}
      {expanded && count > 0 && (
        <PeriodTrades
          key={`${period.from}/${period.to}`}
          period={period}
          scope={scope}
          dateStyle={dateStyle}
          onOpen={onOpen}
        />
      )}
    </section>
  );
}
