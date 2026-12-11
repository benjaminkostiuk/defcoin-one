import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { listTradesOptions, readTradeSummaryOptions } from "@/client/@tanstack/react-query.gen";
import { LoadError } from "@/components/LoadError";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ColumnPicker } from "@/features/trades/ColumnPicker";
import { csvColumns, DateStyleContext } from "@/features/trades/columns";
import { DateFormatSelect } from "@/features/trades/DateFormatSelect";
import { type OpenTrade, OpenTradeContext } from "@/features/trades/EditableCell";
import { ExportButton } from "@/features/trades/ExportButton";
import { Filters } from "@/features/trades/Filters";
import type { Preferences } from "@/features/trades/preferences";
import {
  DEFAULT_PAGE_SIZE,
  exportQuery,
  filtersOf,
  hasFilters,
  NO_FILTERS,
  openQuery,
  openSort,
  PAGE_SIZES,
  pastQuery,
  pastSort,
  type TradesSearch,
} from "@/features/trades/search";
import { Totals } from "@/features/trades/Totals";
import { TradeTable } from "@/features/trades/TradeTable";

type Change = (change: Partial<TradesSearch>, options?: { replace: boolean }) => void;

function Placeholder({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label}>
      <Skeleton className="h-32" />
    </div>
  );
}

function Pagination({
  page,
  pageSize,
  total,
  onChange,
}: {
  page: number;
  pageSize: (typeof PAGE_SIZES)[number];
  total: number;
  onChange: Change;
}) {
  const first = (page - 1) * pageSize + 1;
  const sizes = PAGE_SIZES.map((size) => ({ value: size, label: String(size) }));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <p className="text-muted-foreground">
        Rows {first}–{Math.min(page * pageSize, total)} of {total}
      </p>
      <div className="flex items-center gap-1">
        <span aria-hidden className="mr-1 text-muted-foreground">
          Rows per page
        </span>
        <Select
          items={sizes}
          value={pageSize}
          onValueChange={(size) =>
            onChange({
              page_size: size === DEFAULT_PAGE_SIZE || size === null ? undefined : size,
              page: undefined,
            })
          }
        >
          <SelectTrigger size="sm" aria-label="Rows per page" className="mr-3">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {sizes.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => onChange({ page: page > 2 ? page - 1 : undefined })}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={page * pageSize >= total}
          onClick={() => onChange({ page: page + 1 })}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

/** Ongoing and past trades (L-1). */
export function TradeList({
  search,
  onChange,
  onOpen,
  preferences,
  onPreferences: setPreferences,
}: {
  search: TradesSearch;
  onChange: Change;
  onOpen: OpenTrade;
  preferences: Preferences;
  onPreferences: (change: Partial<Preferences>) => void;
}) {
  const past = pastQuery(search);
  // The rows on screen stay until the next ones arrive.
  const openTrades = useQuery({
    ...listTradesOptions({ query: openQuery(search) }),
    placeholderData: keepPreviousData,
  });
  const pastTrades = useQuery({
    ...listTradesOptions({ query: past }),
    placeholderData: keepPreviousData,
  });
  const summary = useQuery({
    ...readTradeSummaryOptions({ query: filtersOf(search) }),
    placeholderData: keepPreviousData,
  });

  // A saved address can point past the last page.
  const total = pastTrades.isPlaceholderData ? undefined : pastTrades.data?.total;
  const lastPage = total === undefined ? undefined : Math.max(1, Math.ceil(total / past.page_size));
  useEffect(() => {
    if (lastPage !== undefined && past.page > lastPage) {
      onChange({ page: lastPage > 1 ? lastPage : undefined }, { replace: true });
    }
  }, [lastPage, past.page, onChange]);

  const filtered = hasFilters(search);
  if (openTrades.data?.total === 0 && total === 0 && !filtered) {
    return (
      <p className="text-muted-foreground">
        No trades yet.{" "}
        <Link to="/connections" className="underline">
          Import a CSV from Connections
        </Link>
        .
      </p>
    );
  }

  const openSection = () => {
    if (openTrades.isPending) return <Placeholder label="Loading open trades" />;
    if (!openTrades.data) {
      return (
        <LoadError message="Couldn't load open trades." onRetry={() => void openTrades.refetch()} />
      );
    }
    if (openTrades.data.total === 0) {
      return <p className="text-muted-foreground text-sm">No open trades.</p>;
    }
    return (
      <TradeTable
        label="Open trades"
        kind="open"
        trades={openTrades.data.items}
        sort={openSort(search)}
        settings={preferences.open}
        busy={openTrades.isPlaceholderData}
        onSort={({ sort, order }) => onChange({ open_sort: sort, open_order: order })}
      />
    );
  };

  const pastSection = () => {
    if (pastTrades.isPending) return <Placeholder label="Loading past trades" />;
    if (!pastTrades.data) {
      return (
        <LoadError message="Couldn't load past trades." onRetry={() => void pastTrades.refetch()} />
      );
    }
    if (pastTrades.data.total === 0) {
      if (!filtered) return <p className="text-muted-foreground text-sm">No past trades yet.</p>;
      return (
        <div className="flex items-center gap-3 text-muted-foreground text-sm">
          <p>No trades match these filters.</p>
          <Button variant="outline" size="sm" onClick={() => onChange(NO_FILTERS)}>
            Clear filters
          </Button>
        </div>
      );
    }
    return (
      <>
        <TradeTable
          label="Past trades"
          kind="past"
          trades={pastTrades.data.items}
          sort={pastSort(search)}
          settings={preferences.past}
          busy={pastTrades.isPlaceholderData}
          // A new order starts again from its first page.
          onSort={({ sort, order }) => onChange({ sort, order, page: undefined })}
        />
        <Pagination
          page={pastTrades.data.page}
          pageSize={past.page_size}
          total={pastTrades.data.total}
          onChange={onChange}
        />
      </>
    );
  };

  return (
    <DateStyleContext value={preferences.dateStyle}>
      <OpenTradeContext value={onOpen}>
        <div className="flex flex-col gap-6">
          <DateFormatSelect
            value={preferences.dateStyle}
            onChange={(dateStyle) => setPreferences({ dateStyle })}
          />

          <section aria-labelledby="open-trades" className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4">
              <h2 id="open-trades" className="font-semibold text-2xl">
                Open trades
                {openTrades.data && ` (${openTrades.data.total})`}
              </h2>
              <ColumnPicker
                kind="open"
                name="open trades"
                settings={preferences.open}
                onChange={(open) => setPreferences({ open })}
              />
            </div>
            {openSection()}
          </section>

          <section aria-labelledby="past-trades" className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4">
              <h2 id="past-trades" className="font-semibold text-2xl">
                Past trades
              </h2>
              <div className="flex items-center gap-2">
                <ColumnPicker
                  kind="past"
                  name="past trades"
                  settings={preferences.past}
                  onChange={(past) => setPreferences({ past })}
                />
                <ExportButton
                  query={{ ...exportQuery(search), columns: csvColumns(preferences.past) }}
                  disabled={!pastTrades.data?.total}
                />
              </div>
            </div>
            <Filters
              search={search}
              dateStyle={preferences.dateStyle}
              // Different filters mean different pages.
              onChange={(change) => onChange({ ...change, page: undefined })}
            />
            {summary.data && <Totals summary={summary.data} />}
            {summary.isError && (
              <LoadError
                message="Couldn't load the totals."
                onRetry={() => void summary.refetch()}
              />
            )}
            {pastSection()}
          </section>
        </div>
      </OpenTradeContext>
    </DateStyleContext>
  );
}
