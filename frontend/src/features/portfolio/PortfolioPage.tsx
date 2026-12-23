import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { readPortfolioPnlOptions } from "@/client/@tanstack/react-query.gen";
import type { PortfolioPnl } from "@/client/types.gen";
import { LoadError } from "@/components/LoadError";
import { Private } from "@/components/Private";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PnlChart } from "@/features/portfolio/PnlChart";
import { DEFAULT_RANGE, isRange, RANGES } from "@/features/portfolio/search";
import { OUTCOMES } from "@/features/trades/tags";
import { formatMoney } from "@/lib/money";
import { formatDay } from "@/lib/time";

const route = getRouteApi("/app/portfolio");

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  const color =
    Number(value) === 0 ? "" : value.startsWith("-") ? OUTCOMES.loss.text : OUTCOMES.win.text;
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      {/* The sign is the cue; the color only repeats it. */}
      <dd className={`font-semibold text-2xl ${color}`}>
        <Private>{formatMoney(value, { signed: true })}</Private>
      </dd>
      {note && <dd className="text-muted-foreground text-xs">{note}</dd>}
    </div>
  );
}

function Figures({ pnl, rangeName }: { pnl: PortfolioPnl; rangeName: string }) {
  return (
    <dl aria-label="Totals" className="flex flex-wrap items-start gap-x-12 gap-y-2 tabular-nums">
      <Figure label="Total net PnL" value={pnl.ending_pnl} note="All closed trades" />
      <Figure
        label={`Change, ${rangeName}`}
        value={pnl.change_pnl}
        note={`${formatDay(pnl.from_date, "weekday")} to ${formatDay(pnl.to_date, "weekday")} ET`}
      />
      <div>
        <dt className="text-muted-foreground text-xs">Trades closed</dt>
        <dd className="font-semibold text-2xl">{pnl.trades}</dd>
      </div>
    </dl>
  );
}

/** Cumulative net PnL of closed trades over a chosen window (P-1 to P-6). */
export function PortfolioPage() {
  const range = route.useSearch({ select: (search) => search.range ?? DEFAULT_RANGE });
  const navigate = route.useNavigate();
  const rangeName = RANGES.find((entry) => entry.value === range)?.name ?? range;
  const query = useQuery({
    ...readPortfolioPnlOptions({ query: { range } }),
    placeholderData: keepPreviousData,
  });

  const body = () => {
    if (query.isPending) {
      return (
        <div role="status" aria-label="Loading the portfolio">
          <Skeleton className="h-96" />
        </div>
      );
    }
    if (!query.data) {
      return (
        <LoadError message="Couldn't load the portfolio." onRetry={() => void query.refetch()} />
      );
    }
    const pnl = query.data;
    return (
      <>
        <Figures pnl={pnl} rangeName={rangeName} />
        {pnl.trades === 0 && (
          <p className="text-muted-foreground">No closed trades in this range.</p>
        )}
        <PnlChart points={pnl.points} range={range} />
      </>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-semibold text-3xl">Portfolio</h1>
        <ToggleGroup
          aria-label="Range"
          variant="outline"
          spacing={0}
          value={[range]}
          onValueChange={(value) => {
            const next = value[0];
            // Pressing the chosen range again would leave none; keep it.
            if (next && isRange(next)) void navigate({ search: { range: next } });
          }}
        >
          {RANGES.map(({ value, label, name }) => (
            <ToggleGroupItem key={value} value={value} aria-label={name} className="px-4">
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {body()}
    </div>
  );
}
