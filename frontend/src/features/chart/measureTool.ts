import {
  type CandlestickData,
  CrosshairMode,
  type IChartApi,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesPrimitive,
  type Logical,
  type SeriesAttachedParameter,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { ChartColors } from "@/features/chart/colors";
import { formatPercent, formatPrice } from "@/lib/money";

/** A candle's start in Unix seconds, and a price. */
export type MeasurePoint = { time: number; price: number };
export type Measure = { from: MeasurePoint; to: MeasurePoint };

/** How far the pointer may travel between press and release and still count as a click. */
const CLICK_SLOP = 4;
const LABEL_HEIGHT = 20;
const HEAD = 5;
const FONT = "12px system-ui, sans-serif";

/** The price move and the percent move from the first price to the second. */
export function measureLabel({ from, to }: Measure, decimals: number): string {
  // Rounded first, so a move too small to show has no sign.
  const rounded = Number((to.price - from.price).toFixed(decimals));
  const change = formatPrice((rounded || 0).toFixed(decimals), decimals);
  const percent = ((to.price - from.price) / from.price) * 100;
  return `${rounded > 0 ? "+" : ""}${change} (${formatPercent((Number(percent.toFixed(2)) || 0).toFixed(2))})`;
}

/** The open, high, low or close drawn nearest to a height on the chart. */
export function nearestPrice(
  candle: { open: number; high: number; low: number; close: number },
  y: number,
  toY: (price: number) => number | null,
): number {
  const distance = (price: number) => Math.abs((toY(price) ?? Number.POSITIVE_INFINITY) - y);
  return [candle.open, candle.high, candle.low, candle.close].reduce((best, price) =>
    distance(price) < distance(best) ? price : best,
  );
}

/** The box, arrows and label of a measurement, held to its candles and prices. */
export class MeasurePrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private measure: Measure | null = null;
  private decimals = 2;
  private readonly view: IPrimitivePaneView;

  constructor(private readonly colors: ChartColors) {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context, mediaSize }) => this.draw(context, mediaSize)),
    };
    this.view = { zOrder: () => "top", renderer: () => renderer };
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
  }

  detached() {
    this.param = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  setMeasure(measure: Measure | null) {
    this.measure = measure;
    this.param?.requestUpdate();
  }

  current(): Measure | null {
    return this.measure;
  }

  setDecimals(decimals: number) {
    this.decimals = decimals;
    this.param?.requestUpdate();
  }

  private draw(ctx: CanvasRenderingContext2D, pane: { width: number; height: number }) {
    if (!this.param || !this.measure) return;
    const { chart, series } = this.param;
    const { from, to } = this.measure;
    const x1 = chart.timeScale().timeToCoordinate(from.time as UTCTimestamp);
    const x2 = chart.timeScale().timeToCoordinate(to.time as UTCTimestamp);
    const y1 = series.priceToCoordinate(from.price);
    const y2 = series.priceToCoordinate(to.price);
    if (x1 === null || x2 === null || y1 === null || y2 === null) return;
    const color = to.price >= from.price ? this.colors.up : this.colors.down;
    const middle = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };

    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.14;
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.globalAlpha = 1;

    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    arrow(ctx, { x: middle.x, y: y1 }, { x: middle.x, y: y2 });
    arrow(ctx, { x: x1, y: middle.y }, { x: x2, y: middle.y });
    ctx.stroke();

    // Past the end price, on the side the move went, and kept inside the pane.
    const text = measureLabel(this.measure, this.decimals);
    ctx.font = FONT;
    const width = ctx.measureText(text).width + 14;
    const left = clamp(middle.x - width / 2, 2, pane.width - width - 2);
    const top = clamp(y2 < y1 ? y2 - LABEL_HEIGHT - 6 : y2 + 6, 2, pane.height - LABEL_HEIGHT - 2);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(left, top, width, LABEL_HEIGHT, 3);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(text, left + 7, top + LABEL_HEIGHT / 2 + 0.5);
    ctx.restore();
  }
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** A line with a small head at its end, added to the current path. */
function arrow(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  if (Math.hypot(to.x - from.x, to.y - from.y) < HEAD) return;
  for (const side of [-1, 1]) {
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(
      to.x - HEAD * Math.cos(angle + side * 0.6),
      to.y - HEAD * Math.sin(angle + side * 0.6),
    );
  }
}

/**
 * The crosshair follows the pointer, and holds to the candle while Ctrl is down. Shift and a click
 * starts a measurement, the next click ends it, and the one after that removes it. Dragging the
 * chart leaves a finished one alone. Escape drops one that is being made.
 *
 * Attach this before anything else that takes the mouse press, so a measurement wins.
 */
export function attachCursorTools(options: {
  chart: IChartApi;
  series: ISeriesApi<"Candlestick">;
  tool: MeasurePrimitive;
}): { clear: () => void; detach: () => void } {
  const { chart, series, tool } = options;
  const element = chart.chartElement();
  // Set while a measurement is being made: the end follows the pointer.
  let start: MeasurePoint | null = null;
  let pointer = { x: 0, y: 0, ctrl: false };
  let snapping = false;
  let release: ((event: MouseEvent) => void) | null = null;

  const track = (event: MouseEvent) => {
    const box = element.getBoundingClientRect();
    pointer = { x: event.clientX - box.left, y: event.clientY - box.top, ctrl: event.ctrlKey };
  };

  const snap = (on: boolean) => {
    if (on === snapping) return;
    snapping = on;
    chart.applyOptions({
      crosshair: { mode: on ? CrosshairMode.MagnetOHLC : CrosshairMode.Normal },
    });
  };

  const inPane = () => {
    const size = chart.paneSize();
    return pointer.x >= 0 && pointer.x <= size.width && pointer.y >= 0 && pointer.y <= size.height;
  };

  /** The pointer as a candle and a price. Past either end of the data, the last candle there. */
  const point = (): MeasurePoint | null => {
    const candles = series.data() as readonly CandlestickData[];
    const logical = chart.timeScale().coordinateToLogical(pointer.x) as Logical | null;
    if (candles.length === 0 || logical === null) return null;
    const candle = candles[clamp(Math.round(logical), 0, candles.length - 1)] as CandlestickData;
    const price = pointer.ctrl
      ? nearestPrice(candle, pointer.y, (value) => series.priceToCoordinate(value))
      : series.coordinateToPrice(pointer.y);
    return price === null ? null : { time: candle.time as number, price };
  };

  const stretch = () => {
    const end = start && inPane() ? point() : null;
    if (start && end) tool.setMeasure({ from: start, to: end });
  };

  const clear = () => {
    start = null;
    tool.setMeasure(null);
  };

  const forgetRelease = () => {
    if (release) window.removeEventListener("mouseup", release);
    release = null;
  };

  const press = (event: MouseEvent) => {
    if (event.button !== 0) return;
    track(event);
    const take = () => {
      event.stopImmediatePropagation();
      event.preventDefault();
    };
    if (start) {
      if (!inPane()) return;
      take();
      stretch();
      start = null;
    } else if (event.shiftKey && inPane()) {
      const from = point();
      if (!from) return;
      take();
      start = from;
      tool.setMeasure({ from, to: from });
    } else if (tool.current()) {
      // Left to the chart, so a drag still pans. Only a click removes the measurement.
      const down = { x: event.clientX, y: event.clientY };
      forgetRelease();
      release = (up: MouseEvent) => {
        forgetRelease();
        if (Math.hypot(up.clientX - down.x, up.clientY - down.y) <= CLICK_SLOP) clear();
      };
      window.addEventListener("mouseup", release);
    }
  };

  const move = (event: MouseEvent) => {
    track(event);
    // Before the chart draws its crosshair for this move.
    snap(event.ctrlKey);
    stretch();
  };

  const key = (event: KeyboardEvent) => {
    if (event.key === "Control") {
      pointer.ctrl = event.type === "keydown";
      snap(pointer.ctrl);
      stretch();
    } else if (event.key === "Escape" && event.type === "keydown" && start) {
      // Not the drawer's Escape as well.
      event.stopPropagation();
      clear();
    }
  };
  // A key let go while another window has the focus is never reported.
  const blur = () => snap(false);

  element.addEventListener("mousedown", press, true);
  element.addEventListener("mousemove", move, true);
  window.addEventListener("keydown", key, true);
  window.addEventListener("keyup", key, true);
  window.addEventListener("blur", blur);
  return {
    clear,
    detach: () => {
      forgetRelease();
      element.removeEventListener("mousedown", press, true);
      element.removeEventListener("mousemove", move, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", blur);
    },
  };
}
