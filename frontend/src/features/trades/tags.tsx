import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { TradeRow } from "@/client/types.gen";
import { Badge } from "@/components/ui/badge";

// Color is never the only cue: each tag also has its word, and directions an arrow.
const DIRECTIONS = {
  long: { label: "Long", Icon: ArrowUpRight, className: "border-long/50 text-long" },
  short: { label: "Short", Icon: ArrowDownRight, className: "border-short/50 text-short" },
};

export const OUTCOMES = {
  win: { label: "Win", tag: "bg-win-tint text-win", text: "text-win" },
  loss: { label: "Loss", tag: "bg-loss-tint text-loss", text: "text-loss" },
  breakeven: {
    label: "Break-even",
    tag: "bg-breakeven-tint text-breakeven",
    text: "text-breakeven",
  },
};

const MARKETS = {
  perp: { label: "Perpetual", className: "bg-perp-tint text-perp" },
  spot: { label: "Spot", className: "bg-spot-tint text-spot" },
};

function marketOf(contractType: string) {
  // Variational also has "perpetual_rwa_future", for real-world assets.
  if (contractType.startsWith("perpetual")) return MARKETS.perp;
  if (contractType.includes("spot")) return MARKETS.spot;
  return null;
}

/** Whether an instrument is a perpetual or spot. Hovering gives the exchange's own name. */
export function MarketTag({ contractType }: { contractType: string }) {
  const name = contractType.replaceAll("_", " ");
  const market = marketOf(contractType);
  return (
    <Badge variant="secondary" className={market?.className} title={name}>
      {market?.label ?? name}
    </Badge>
  );
}

export function DirectionTag({ direction }: { direction: TradeRow["direction"] }) {
  const { label, Icon, className } = DIRECTIONS[direction];
  return (
    <Badge variant="outline" className={className}>
      <Icon aria-hidden />
      {label}
    </Badge>
  );
}

export function OutcomeTag({ outcome }: { outcome: NonNullable<TradeRow["outcome"]> }) {
  const { label, tag } = OUTCOMES[outcome];
  return <Badge className={tag}>{label}</Badge>;
}
