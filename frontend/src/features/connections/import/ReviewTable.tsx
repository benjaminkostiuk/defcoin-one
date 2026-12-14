import { useState } from "react";
import { Private } from "@/components/Private";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type Choices,
  isTicked,
  type Row,
  type RowStatus,
  STATUS_LABELS,
} from "@/features/connections/import/rows";
import { formatDecimal } from "@/lib/money";
import { formatDateTimeET } from "@/lib/time";

export const PAGE_SIZE = 100;

const FILTERS = ["all", "new", "changed", "duplicate", "skipped", "invalid"] as const;
type Filter = (typeof FILTERS)[number];

const BADGES = {
  new: "default",
  changed: "outline",
  duplicate: "secondary",
  skipped: "secondary",
  invalid: "destructive",
} as const satisfies Record<RowStatus, string>;

const SIDES = { buy: "Buy", sell: "Sell" };
const KINDS = { trade: "Trade", liquidation: "Liquidation", settlement: "Settlement" };

/** The parsed rows, filtered and paged here because nothing is stored yet. */
export function ReviewTable({
  rows,
  choices,
  showFileName,
  disabled,
  onTick,
}: {
  rows: Row[];
  choices: Choices;
  showFileName: boolean;
  disabled: boolean;
  onTick: (keys: string[], ticked: boolean) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);

  const matching = (value: Filter) =>
    value === "all" ? rows : rows.filter((row) => row.status === value);
  const shown = matching(filter);
  // Removing a file can leave the page past the end.
  const current = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1));
  const start = current * PAGE_SIZE;
  const visible = shown.slice(start, start + PAGE_SIZE);

  // The header box covers every page of the filter, not only the visible one.
  const selectable = shown.filter((row) => row.fill);
  const ticked = selectable.filter((row) => isTicked(row, choices)).length;
  const all = selectable.length > 0 && ticked === selectable.length;

  const hasFee = rows.some((row) => row.fill?.fee != null);
  // Time, instrument, side, quantity, price, type and perhaps fee.
  const fillColumns = hasFee ? 7 : 6;

  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-wrap gap-1">
        <legend className="sr-only">Filter rows</legend>
        {FILTERS.map((value) => (
          <Button
            key={value}
            size="sm"
            variant={filter === value ? "secondary" : "outline"}
            aria-pressed={filter === value}
            onClick={() => {
              setFilter(value);
              setPage(0);
            }}
          >
            {value === "all" ? "All" : STATUS_LABELS[value]} {matching(value).length}
          </Button>
        ))}
      </fieldset>

      <Table className="tabular-nums">
        <TableHeader>
          <TableRow>
            <TableHead>
              <Checkbox
                aria-label="Select all shown"
                checked={all}
                indeterminate={!all && ticked > 0}
                disabled={disabled || selectable.length === 0}
                onCheckedChange={(checked) =>
                  onTick(
                    selectable.map((row) => row.key),
                    checked,
                  )
                }
              />
            </TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Time (ET)</TableHead>
            <TableHead>Instrument</TableHead>
            <TableHead>Side</TableHead>
            <TableHead className="text-right">Quantity</TableHead>
            <TableHead className="text-right">Price</TableHead>
            {hasFee && <TableHead className="text-right">Fee</TableHead>}
            <TableHead>Type</TableHead>
            <TableHead className="text-right">Line</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.map((row) => {
            const where = showFileName ? `${row.fileName}:${row.line}` : String(row.line);
            const { fill } = row;
            return (
              <TableRow key={row.key}>
                <TableCell>
                  {fill && (
                    <Checkbox
                      aria-label={`Select line ${where}`}
                      checked={isTicked(row, choices)}
                      disabled={disabled}
                      onCheckedChange={(checked) => onTick([row.key], checked)}
                    />
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={BADGES[row.status]}>{STATUS_LABELS[row.status]}</Badge>
                </TableCell>
                {fill ? (
                  <>
                    <TableCell>{formatDateTimeET(fill.executed_at)}</TableCell>
                    <TableCell>
                      {fill.instrument.base_asset}{" "}
                      <span className="text-muted-foreground">
                        {fill.instrument.contract_type.replaceAll("_", " ")}
                      </span>
                    </TableCell>
                    <TableCell>{SIDES[fill.side]}</TableCell>
                    <TableCell className="text-right">
                      <Private>{formatDecimal(fill.quantity)}</Private>
                    </TableCell>
                    <TableCell className="text-right">{formatDecimal(fill.price)}</TableCell>
                    {hasFee && (
                      <TableCell className="text-right">
                        {fill.fee === null ? "—" : <Private>{formatDecimal(fill.fee)}</Private>}
                      </TableCell>
                    )}
                    <TableCell>{KINDS[fill.kind]}</TableCell>
                  </>
                ) : (
                  <TableCell colSpan={fillColumns} className="whitespace-normal">
                    {row.message}
                  </TableCell>
                )}
                <TableCell className="text-right text-muted-foreground">{where}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">No rows to show.</p>
      ) : (
        <div className="flex items-center justify-between text-sm">
          <p className="text-muted-foreground">
            Rows {start + 1}–{start + visible.length} of {shown.length}
          </p>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="outline"
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={start + PAGE_SIZE >= shown.length}
              onClick={() => setPage(current + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
