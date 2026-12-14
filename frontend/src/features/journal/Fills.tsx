import type { TradeDetail } from "@/client/types.gen";
import { Private } from "@/components/Private";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDecimal, formatMoney, formatPrice } from "@/lib/money";
import { type DateStyle, formatDateTimeET, formatTradeTimeET } from "@/lib/time";

// Sides are filled chips and roles are outlined ones, so the two columns read apart.
const SIDES = {
  buy: { label: "Buy", className: "bg-win-tint text-win" },
  sell: { label: "Sell", className: "bg-loss-tint text-loss" },
};
const ROLES = {
  open: { label: "Open", className: "border-loss/50 text-loss" },
  close: { label: "Close", className: "border-win/50 text-win" },
};

/** Every fill of the trade, oldest first (T-1). */
export function Fills({ trade, dateStyle }: { trade: TradeDetail; dateStyle: DateStyle }) {
  // What a role opens or closes is the trade's own side.
  const direction = trade.direction === "long" ? "Long" : "Short";
  return (
    <section aria-labelledby="fills" className="flex flex-col gap-2">
      <h3 id="fills" className="font-semibold">
        Fills ({trade.fills.length})
      </h3>
      <Table aria-label="Fills" className="tabular-nums" containerClassName="rounded-lg border">
        <TableHeader>
          <TableRow>
            <TableHead>Time (ET)</TableHead>
            <TableHead>Side</TableHead>
            <TableHead>Role</TableHead>
            <TableHead className="text-right">Quantity</TableHead>
            <TableHead className="text-right">Price</TableHead>
            <TableHead className="text-right">Fee</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {trade.fills.map((fill) => (
            <TableRow key={fill.id}>
              <TableCell title={`${formatDateTimeET(fill.executed_at)} ET`}>
                {formatTradeTimeET(fill.executed_at, dateStyle)}
              </TableCell>
              <TableCell>
                <Badge className={SIDES[fill.side].className}>{SIDES[fill.side].label}</Badge>
                {fill.kind !== "trade" && ` (${fill.kind})`}
              </TableCell>
              <TableCell>
                <Badge variant="outline" className={ROLES[fill.role].className}>
                  {ROLES[fill.role].label} {direction}
                </Badge>
              </TableCell>
              <TableCell className="text-right">
                <Private>{formatDecimal(fill.quantity)}</Private>
                {/* One fill that flipped the position belongs partly to the next trade. */}
                {fill.quantity !== fill.fill_quantity && (
                  <span className="text-muted-foreground">
                    {" "}
                    of <Private>{formatDecimal(fill.fill_quantity)}</Private>
                  </span>
                )}
              </TableCell>
              <TableCell className="text-right">
                {formatPrice(fill.price, trade.price_decimals)}
              </TableCell>
              <TableCell className="text-right">
                {fill.fee === null ? "—" : <Private>{formatMoney(fill.fee)}</Private>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
