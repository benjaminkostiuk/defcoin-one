import {
  columnOrderingFeature,
  columnVisibilityFeature,
  createColumnHelper,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { cn } from "cn";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useContext, useRef } from "react";
import type { TradeRow } from "@/client/types.gen";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  COLUMNS,
  type ColumnSettings,
  columnsFor,
  orderedColumns,
  type TableKind,
  type TradeColumn,
} from "@/features/trades/columns";
import { EditableCell, OpenTradeContext } from "@/features/trades/EditableCell";
import { isSortField, type Sort } from "@/features/trades/search";

const features = tableFeatures({
  columnOrderingFeature,
  columnVisibilityFeature,
  rowSortingFeature,
});
const helper = createColumnHelper<typeof features, TradeRow>();

/** The keyboard's way into a trade; a click anywhere on the row does the same. */
function AssetCell({ trade, column }: { trade: TradeRow; column: TradeColumn }) {
  const open = useContext(OpenTradeContext);
  return (
    <button
      type="button"
      className="rounded-md focus-visible:outline-2 focus-visible:outline-ring"
      aria-label={`Open ${trade.instrument.base_asset} trade`}
      onClick={() => open(trade.id)}
    >
      {column.cell(trade)}
    </button>
  );
}

const definitions = (kind: TableKind) =>
  helper.columns(
    columnsFor(kind).map((column) =>
      helper.accessor((trade) => trade, {
        id: column.id,
        header: column.label,
        cell: ({ row }) => {
          if (column.id === "asset") return <AssetCell trade={row.original} column={column} />;
          const { edit } = column;
          if (!edit) return column.cell(row.original);
          return <EditableCell trade={row.original} column={{ ...column, edit }} />;
        },
        enableSorting: isSortField(column.id),
      }),
    ),
  );

const DEFINITIONS = { open: definitions("open"), past: definitions("past") };
const ALIGN = new Map(
  COLUMNS.map((column) => [
    column.id,
    column.numeric ? "text-right" : column.centered ? "text-center" : undefined,
  ]),
);

// Cells filled by their editor, where a near miss shouldn't open the trade. Outcome is only its tag.
const EDITABLE = new Set(
  COLUMNS.filter((column) => column.edit && column.edit.kind !== "outcome").map(({ id }) => id),
);

// The first column stays in view while the rest scroll sideways (L-2). The tiny width keeps it
// to its contents: spare room goes to the other columns.
const PINNED = "sticky left-0 w-px shadow-[inset_-1px_0_0_var(--border)]";

/** One table of trades. The server sorts and pages; this only shows what it sent (L-1 to L-3). */
export function TradeTable({
  label,
  kind,
  trades,
  sort,
  settings,
  busy,
  onSort,
}: {
  label: string;
  kind: TableKind;
  trades: TradeRow[];
  sort: Sort;
  settings: ColumnSettings;
  /** The rows on screen are from the previous request. */
  busy: boolean;
  onSort: (sort: Sort) => void;
}) {
  const open = useContext(OpenTradeContext);
  // A click that only closes a cell editor must not also open the trade under it.
  const leavingEditor = useRef(false);
  const sorting = [{ id: sort.sort, desc: sort.order === "desc" }];
  const table = useTable({
    features,
    columns: DEFINITIONS[kind],
    data: trades,
    getRowId: (trade) => trade.id,
    manualSorting: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
    sortDescFirst: true,
    state: {
      sorting,
      // The asset is not movable, so it always leads.
      columnOrder: ["asset", ...orderedColumns(kind, settings.order).map(({ id }) => id)],
      columnVisibility: Object.fromEntries(settings.hidden.map((id) => [id, false])),
    },
    onSortingChange: (updater) => {
      const [next] = typeof updater === "function" ? updater(sorting) : updater;
      if (next && isSortField(next.id)) {
        onSort({ sort: next.id, order: next.desc ? "desc" : "asc" });
      }
    },
  });

  return (
    <Table
      aria-label={label}
      aria-busy={busy}
      className={cn("tabular-nums", busy && "opacity-60")}
      containerClassName="max-h-[70vh] overflow-auto rounded-lg border"
    >
      <TableHeader>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header, index) => {
              const sorted = header.column.getIsSorted();
              const Arrow = sorted === "asc" ? ArrowUp : ArrowDown;
              return (
                <TableHead
                  key={header.id}
                  aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : undefined}
                  className={cn(
                    "sticky top-0 z-10 bg-muted",
                    index === 0 && PINNED,
                    index === 0 && "z-20",
                    ALIGN.get(header.column.id),
                  )}
                >
                  {header.column.getCanSort() ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 hover:underline"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      <table.FlexRender header={header} />
                      {sorted && <Arrow aria-hidden className="size-3.5" />}
                    </button>
                  ) : (
                    <table.FlexRender header={header} />
                  )}
                </TableHead>
              );
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow
            key={row.id}
            className="group/row cursor-pointer"
            onPointerDownCapture={() => {
              leavingEditor.current = document.activeElement?.matches("input, textarea") ?? false;
            }}
            onClick={(event) => {
              const target = event.target as HTMLElement;
              // Cell editors and their popups handle their own clicks.
              if (!event.currentTarget.contains(target)) return;
              if (target.closest("button, a, input, textarea, [data-editable]")) return;
              if (leavingEditor.current) return;
              open(row.original.id);
            }}
          >
            {row.getVisibleCells().map((cell, index) => (
              <TableCell
                key={cell.id}
                data-editable={EDITABLE.has(cell.column.id) || undefined}
                className={cn(
                  index === 0 && PINNED,
                  index === 0 && "z-[1] bg-background group-hover/row:bg-muted",
                  ALIGN.get(cell.column.id),
                )}
              >
                <table.FlexRender cell={cell} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
