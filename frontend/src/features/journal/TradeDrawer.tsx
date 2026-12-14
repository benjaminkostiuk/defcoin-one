import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Check, X } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { readTradeOptions } from "@/client/@tanstack/react-query.gen";
import type { TradeDetail } from "@/client/types.gen";
import { LoadError } from "@/components/LoadError";
import { Private } from "@/components/Private";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ConflictDialog } from "@/features/journal/ConflictDialog";
import { Fills } from "@/features/journal/Fills";
import { FIELD_LABELS, isMoney, latest, targetOf, unsavedOf } from "@/features/journal/fields";
import { JournalFields } from "@/features/journal/JournalFields";
import { useEntry, useSaveQueue } from "@/features/journal/JournalProvider";
import type { Entry, Field } from "@/features/journal/saveQueue";
import { AssetIcon } from "@/features/trades/AssetIcon";
import { CLOSE_REASONS, REVIEW_FLAGS } from "@/features/trades/columns";
import { DirectionTag, MarketTag, OUTCOMES, OutcomeTag } from "@/features/trades/tags";
import { UnrealizedPnl } from "@/features/trades/UnrealizedPnl";
import { ApiError } from "@/lib/api";
import { MASK, useMasked } from "@/lib/mask";
import { formatDecimal, formatMoney, formatPercent, formatPrice, formatR } from "@/lib/money";
import { type DateStyle, formatDuration, formatTradeTimeET } from "@/lib/time";

// The chart library is only fetched when a trade is opened.
const ChartPanel = lazy(() => import("@/features/chart/ChartPanel"));

function SaveStatus({ entry }: { entry: Entry | undefined }) {
  const queue = useSaveQueue();
  const status = entry?.status;
  const failed = status === "failed" || status === "conflict";
  return (
    <div className="flex items-center gap-2 text-sm">
      <p role="status" className={failed ? "text-destructive" : "text-muted-foreground"}>
        {(status === "waiting" || status === "saving") && "Saving…"}
        {status === "saved" && (
          <span className="flex items-center gap-1">
            <Check aria-hidden className="size-4" />
            Saved
          </span>
        )}
        {failed && `Not saved${entry?.error ? `: ${entry.error}` : ""}`}
      </p>
      {status === "failed" && entry && (
        <Button size="sm" variant="outline" onClick={() => queue.retry(entry.id)}>
          Retry
        </Button>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="truncate">{children}</dd>
    </div>
  );
}

const orDash = (value: string | null, format: (value: string) => ReactNode) =>
  value === null ? "—" : format(value);

// Amounts of money, which masking hides.
const money = (value: string) => <Private>{formatMoney(value)}</Private>;
const signedMoney = (value: string) => <Private>{formatMoney(value, { signed: true })}</Private>;

function Summary({ trade, dateStyle }: { trade: TradeDetail; dateStyle: DateStyle }) {
  const time = (at: string | null) => (at ? formatTradeTimeET(at, dateStyle) : "—");
  const price = (value: string) => formatPrice(value, trade.price_decimals);
  const { connection } = trade;
  return (
    <dl className="grid grid-cols-6 gap-x-4 gap-y-2 text-sm tabular-nums">
      <Fact label="Opened (ET)">{time(trade.opened_at)}</Fact>
      <Fact label="Closed (ET)">{time(trade.closed_at)}</Fact>
      <Fact label="Duration">
        {trade.duration_seconds === null ? "—" : formatDuration(trade.duration_seconds)}
      </Fact>
      <Fact label="Size">
        <Private>{formatDecimal(trade.size)}</Private>
      </Fact>
      <Fact label="Entry">{price(trade.open_price)}</Fact>
      <Fact label="Exit">{orDash(trade.close_price, price)}</Fact>
      <Fact label="Gross PnL">{orDash(trade.gross_pnl, signedMoney)}</Fact>
      <Fact label="Fees">{orDash(trade.fees, money)}</Fact>
      <Fact label="Funding">{orDash(trade.funding, money)}</Fact>
      <Fact label="Initial risk">{orDash(trade.initial_risk, money)}</Fact>
      <Fact label="Connection">
        {connection.deleted ? `${connection.nickname} (deleted)` : connection.nickname}
      </Fact>
      <Fact label="Closed by">{trade.close_reason ? CLOSE_REASONS[trade.close_reason] : "—"}</Fact>
    </dl>
  );
}

function Results({ trade }: { trade: TradeDetail }) {
  if (trade.status !== "closed") {
    return (
      <p className="flex items-baseline gap-2 text-sm">
        <span className="text-muted-foreground">Unrealized PnL</span>
        <span className="font-semibold text-lg">
          <UnrealizedPnl trade={trade} />
        </span>
      </p>
    );
  }
  const color = trade.outcome ? OUTCOMES[trade.outcome].text : undefined;
  return (
    <p className={`flex gap-4 font-semibold text-lg tabular-nums ${color}`}>
      <span>{orDash(trade.net_pnl, signedMoney)}</span>
      <span>{orDash(trade.r_multiple, formatR)}</span>
      <span>{orDash(trade.pnl_pct, formatPercent)}</span>
    </p>
  );
}

function Journal({
  trade,
  entry,
  dateStyle,
  focusNotes,
}: {
  trade: TradeDetail;
  entry: Entry | undefined;
  dateStyle: DateStyle;
  focusNotes: boolean;
}) {
  const queue = useSaveQueue();
  const changes = unsavedOf(entry);
  const merged =
    trade.review_flags.includes("merged_journals") && !changes.merged_journals_reviewed;
  const flags = trade.review_flags.filter((flag) => flag !== "merged_journals");
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <Summary trade={trade} dateStyle={dateStyle} />
        {flags.length > 0 && (
          <p className="flex gap-2">
            {flags.map((flag) => (
              <Badge key={flag} variant="secondary">
                {REVIEW_FLAGS[flag] ?? flag.replaceAll("_", " ")}
              </Badge>
            ))}
          </p>
        )}
        {merged && (
          <Alert>
            <AlertTitle className="flex items-center justify-between gap-4">
              Another trade's journal was merged into this one. Check the notes and values.
              <Button
                size="sm"
                variant="outline"
                onClick={() => queue.edit(targetOf(trade), { merged_journals_reviewed: true })}
              >
                Mark reviewed
              </Button>
            </AlertTitle>
          </Alert>
        )}
        <div className="grid grid-cols-2 items-start gap-6 border-t pt-4">
          <div className="min-w-0">
            <JournalFields trade={trade} changes={changes} focusNotes={focusNotes} />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <Suspense fallback={<Skeleton aria-label="Loading chart" className="h-96" />}>
              <ChartPanel trade={trade} changes={changes} />
            </Suspense>
            <Fills trade={trade} dateStyle={dateStyle} />
          </div>
        </div>
      </div>
      <ConflictDialog tradeId={trade.id} />
    </>
  );
}

/** A trade that was merged away, with anything typed for it that never got saved. */
function Gone({ entry }: { entry: Entry | undefined }) {
  const queue = useSaveQueue();
  const masked = useMasked();
  const unsaved = Object.entries(unsavedOf(entry)) as [Field, unknown][];
  return (
    <div className="flex flex-col gap-4 p-4">
      <p>This trade no longer exists. An import may have merged it into another.</p>
      {entry && unsaved.length > 0 && (
        <>
          <p>This was never saved. Copy what you need, then discard it.</p>
          <Textarea
            readOnly
            aria-label="Unsaved changes"
            value={unsaved
              .map(([field, value]) => {
                const shown = masked && isMoney(field) && value ? MASK : (value ?? "");
                return `${FIELD_LABELS[field]}:\n${shown}`;
              })
              .join("\n\n")}
          />
          <Button variant="outline" className="self-start" onClick={() => queue.discard(entry.id)}>
            Discard
          </Button>
        </>
      )}
    </div>
  );
}

// The whole panel slides in from the edge, and a little quicker back out.
const SLIDE = [
  "duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] data-ending-style:duration-300",
  "data-starting-style:opacity-100 data-ending-style:opacity-100",
  "data-[side=right]:data-starting-style:translate-x-full",
  "data-[side=right]:data-ending-style:translate-x-full",
  "motion-reduce:transition-none",
].join(" ");

export type TradeDrawerProps = {
  tradeId: string;
  open: boolean;
  /** Start with the cursor in the notes. */
  focusNotes: boolean;
  dateStyle: DateStyle;
  onClose: () => void;
};

/** One trade and its journal, in a drawer over the list. */
export function TradeDrawer({ tradeId, open, focusNotes, dateStyle, onClose }: TradeDrawerProps) {
  const queue = useSaveQueue();
  const entry = useEntry(tradeId);
  const query = useQuery(readTradeOptions({ path: { trade_id: tradeId } }));
  const title = useRef<HTMLHeadingElement>(null);
  const trade = query.data && latest(query.data, entry);
  const gone = query.error instanceof ApiError && query.error.status === 404;
  // Mounted closed and opened straight after: one that mounts open appears without sliding.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Closing, by whatever route, saves what is waiting for a pause in typing.
  useEffect(() => {
    if (!open) return;
    return () => queue.flush(tradeId);
  }, [open, tradeId, queue]);

  return (
    <Sheet open={open && mounted} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={title}
        className={cn(
          "gap-0 data-[side=right]:w-[min(90rem,calc(100vw-5rem))] data-[side=right]:sm:max-w-none",
          SLIDE,
        )}
      >
        <header className="flex flex-wrap items-center gap-2 border-b p-4">
          {trade && <AssetIcon instrument={trade.instrument} />}
          <SheetTitle ref={title} tabIndex={-1} className="font-semibold text-xl outline-none">
            {trade ? trade.instrument.base_asset : "Trade"}
          </SheetTitle>
          {trade && (
            <>
              <MarketTag contractType={trade.instrument.contract_type} />
              <DirectionTag direction={trade.direction} />
              {trade.outcome && <OutcomeTag outcome={trade.outcome} />}
              {trade.status === "open" && <Badge variant="secondary">Open</Badge>}
            </>
          )}
          <div className="ml-auto flex items-center gap-6">
            {trade && <Results trade={trade} />}
            <SaveStatus entry={entry} />
            <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
              <X aria-hidden />
            </Button>
          </div>
        </header>
        {query.isPending && (
          <div role="status" aria-label="Loading trade" className="p-4">
            <Skeleton className="h-64" />
          </div>
        )}
        {gone && <Gone entry={entry} />}
        {!gone && query.isError && !trade && (
          <div className="p-4">
            <LoadError message="Couldn't load this trade." onRetry={() => void query.refetch()} />
          </div>
        )}
        {!gone && trade && (
          <Journal
            // A different trade starts with fresh inputs and editor.
            key={trade.id}
            trade={trade}
            entry={entry}
            dateStyle={dateStyle}
            focusNotes={focusNotes}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
