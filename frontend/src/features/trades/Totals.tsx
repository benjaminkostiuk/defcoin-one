import type { ReactNode } from "react";
import type { TradeSummary } from "@/client/types.gen";
import { Private } from "@/components/Private";
import { OUTCOMES } from "@/features/trades/tags";
import { formatMoney, formatPercent, formatR } from "@/lib/money";

function signColor(value: string | null) {
  if (value === null || value === "0") return undefined;
  return value.startsWith("-") ? OUTCOMES.loss.text : OUTCOMES.win.text;
}

function Total({
  label,
  value,
  className,
  note,
}: {
  label: string;
  value: ReactNode;
  className?: string;
  note?: string;
}) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className={`font-semibold text-lg ${className ?? ""}`}>{value}</dd>
      {note && <dd className="text-muted-foreground text-xs">{note}</dd>}
    </div>
  );
}

/** What every trade matching the filters adds up to, not just the page shown (L-6). */
export function Totals({ summary }: { summary: TradeSummary }) {
  const { count, net_pnl, win_rate_pct, total_r, missing_r, wins, losses, breakevens } = summary;
  return (
    <dl aria-label="Totals" className="flex flex-wrap items-start gap-x-10 gap-y-2 tabular-nums">
      <Total label="Trades" value={String(count)} />
      <Total
        label="Net PnL"
        value={net_pnl === null ? "—" : <Private>{formatMoney(net_pnl, { signed: true })}</Private>}
        className={signColor(net_pnl)}
      />
      <Total
        label="Win rate"
        // A rate has no sign.
        value={win_rate_pct === null ? "—" : formatPercent(win_rate_pct).replace("+", "")}
        note="Without break-evens"
      />
      <Total
        label="Total R"
        value={total_r === null ? "—" : formatR(total_r)}
        className={signColor(total_r)}
        note={missing_r > 0 ? `${missing_r} without R` : undefined}
      />
      <div>
        <dt className="text-muted-foreground text-xs">Outcomes</dt>
        <dd className="flex gap-3 font-semibold text-lg">
          <span className={OUTCOMES.win.text}>
            {wins} {wins === 1 ? "win" : "wins"}
          </span>
          <span className={OUTCOMES.loss.text}>
            {losses} {losses === 1 ? "loss" : "losses"}
          </span>
          <span className={OUTCOMES.breakeven.text}>{breakevens} break-even</span>
        </dd>
      </div>
    </dl>
  );
}
