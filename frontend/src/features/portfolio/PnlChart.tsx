import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import type { PortfolioPoint } from "@/client/types.gen";
import { Private } from "@/components/Private";
import { type ChartConfig, ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { OUTCOMES } from "@/features/trades/tags";
import { MASK, useMasked } from "@/lib/mask";
import { formatMoney, formatWholeMoney } from "@/lib/money";
import { formatAxisDay, formatDay } from "@/lib/time";

const CONFIG = {
  total: { label: "Total net PnL", color: "var(--color-foreground)" },
} satisfies ChartConfig;

// The one place a dollar amount becomes a number: to place the line on the page. What is read
// out stays the API's own string.
type Plotted = PortfolioPoint & { total: number };

const plot = (points: PortfolioPoint[]): Plotted[] =>
  points.map((point) => ({ ...point, total: Number(point.cumulative_pnl) }));

const colorOf = (value: string) => {
  if (Number(value) === 0) return undefined;
  return value.startsWith("-") ? OUTCOMES.loss.text : OUTCOMES.win.text;
};

function DayTooltip({ point }: { point: PortfolioPoint }) {
  return (
    <div className="grid min-w-44 gap-1.5 rounded-lg border bg-background px-3 py-2 text-xs tabular-nums shadow-xl">
      <div className="font-medium">{formatDay(point.date, "weekday")}</div>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">Day</dt>
        <dd className={`text-right ${colorOf(point.net_pnl) ?? ""}`}>
          <Private>{formatMoney(point.net_pnl, { signed: true })}</Private>
        </dd>
        <dt className="text-muted-foreground">Total</dt>
        <dd className={`text-right font-medium ${colorOf(point.cumulative_pnl) ?? ""}`}>
          <Private>{formatMoney(point.cumulative_pnl, { signed: true })}</Private>
        </dd>
      </dl>
    </div>
  );
}

/** The running total of net PnL, a point for every ET day (P-1, P-4, P-5). */
export function PnlChart({ points, range }: { points: PortfolioPoint[]; range: string }) {
  const masked = useMasked();
  const data = plot(points);
  // Long windows span years, so the labels carry one.
  const withYear = range === "1y" || range === "5y";

  return (
    <ChartContainer
      config={CONFIG}
      className="aspect-auto h-96 w-full"
      role="img"
      aria-label={`Cumulative net PnL, ${points.length} days`}
    >
      <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="date"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={48}
          tickFormatter={(day: string) => formatAxisDay(day, { year: withYear })}
        />
        <YAxis
          width={72}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          domain={["auto", "auto"]}
          tickFormatter={(value: number) => (masked ? MASK : formatWholeMoney(String(value)))}
        />
        <ReferenceLine y={0} stroke="var(--color-border)" strokeDasharray="4 4" />
        <ChartTooltip
          cursor={{ strokeDasharray: "4 4" }}
          content={({ active, payload }) => {
            const point = active ? (payload?.[0]?.payload as Plotted | undefined) : undefined;
            return point ? <DayTooltip point={point} /> : null;
          }}
        />
        <Line
          dataKey="total"
          type="stepAfter"
          stroke="var(--color-total)"
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 4 }}
          isAnimationActive={false}
        />
      </LineChart>
    </ChartContainer>
  );
}
