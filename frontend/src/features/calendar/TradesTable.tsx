import { cn } from "cn";
import type { TradeRow } from "@/client/types.gen";
import { Private } from "@/components/Private";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AssetIcon } from "@/features/trades/AssetIcon";
import { DirectionTag, OUTCOMES, OutcomeTag } from "@/features/trades/tags";
import { formatMoney, formatR } from "@/lib/money";
import { type DateStyle, formatTradeTimeET } from "@/lib/time";

const DASH = "—";

/** A few trades as a table, so each figure lines up under its heading whatever the row says. */
export function TradesTable({
  label,
  trades,
  dateStyle,
  onOpen,
  className,
  containerClassName,
}: {
  label: string;
  trades: TradeRow[];
  /** Adds a column for when each trade closed, in this style. */
  dateStyle?: DateStyle;
  /** Makes each row open its trade. */
  onOpen?: (trade: string) => void;
  className?: string;
  containerClassName?: string;
}) {
  const head = "h-8 px-2 font-normal text-muted-foreground text-xs";
  const cell = "px-2 py-1.5";
  return (
    <Table
      aria-label={label}
      className={cn("tabular-nums", className)}
      containerClassName={containerClassName}
    >
      <TableHeader className="sticky top-0 z-10 bg-background">
        <TableRow className="hover:bg-transparent">
          {dateStyle && <TableHead className={head}>Closed (ET)</TableHead>}
          <TableHead className={head}>Asset</TableHead>
          <TableHead className={cn(head, "text-center")}>Direction</TableHead>
          <TableHead className={cn(head, "text-right")}>Net PnL</TableHead>
          <TableHead className={cn(head, "text-right")}>R</TableHead>
          <TableHead className={cn(head, "text-center")}>Outcome</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {trades.map((trade) => {
          const color = trade.outcome ? OUTCOMES[trade.outcome].text : undefined;
          return (
            <TableRow
              key={trade.id}
              className={onOpen && "cursor-pointer"}
              onClick={onOpen && (() => onOpen(trade.id))}
            >
              {dateStyle && (
                <TableCell className={cn(cell, "text-muted-foreground text-xs")}>
                  {trade.closed_at ? formatTradeTimeET(trade.closed_at, dateStyle) : DASH}
                </TableCell>
              )}
              <TableCell className={cell}>
                {/* The keyboard's way in; a click anywhere on the row does the same. */}
                <button
                  type="button"
                  className="flex items-center gap-1.5 rounded-md font-medium focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={
                    onOpen
                      ? `Open ${trade.instrument.base_asset} trade`
                      : trade.instrument.base_asset
                  }
                  disabled={!onOpen}
                  onClick={(event) => {
                    // The row would open it a second time.
                    event.stopPropagation();
                    onOpen?.(trade.id);
                  }}
                >
                  <AssetIcon instrument={trade.instrument} />
                  {trade.instrument.base_asset}
                </button>
              </TableCell>
              <TableCell className={cn(cell, "text-center")}>
                <DirectionTag direction={trade.direction} />
              </TableCell>
              <TableCell className={cn(cell, "text-right", color)}>
                {trade.net_pnl === null ? (
                  DASH
                ) : (
                  <Private>{formatMoney(trade.net_pnl, { signed: true })}</Private>
                )}
              </TableCell>
              <TableCell className={cn(cell, "text-right", color)}>
                {trade.r_multiple === null ? DASH : formatR(trade.r_multiple)}
              </TableCell>
              <TableCell className={cn(cell, "text-center")}>
                {trade.outcome ? <OutcomeTag outcome={trade.outcome} /> : DASH}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
