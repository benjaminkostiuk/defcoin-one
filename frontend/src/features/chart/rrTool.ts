import type {
  AutoscaleInfo,
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
  UTCTimestamp,
} from "lightweight-charts";
import {
  type ChartColors,
  STOP_COLOR,
  STOP_TEXT,
  TARGET_COLOR,
  TARGET_TEXT,
} from "@/features/chart/colors";
import {
  type Drag,
  dragHandle,
  type Handle,
  labelLevel,
  type RrLevels,
  spreadLabels,
} from "@/features/chart/levels";

/** The first and last candle the trade covers, in Unix seconds. */
export type Span = { from: number; to: number };

export type RrState = {
  levels: RrLevels | null;
  span: Span | null;
  /** Position size, for the dollar amounts. */
  size: number;
  decimals: number;
  /** Whether dollar amounts are hidden. */
  masked: boolean;
};

type Geometry = { x1: number; x2: number; entry: number; stop: number; target: number };

/** How close to a line, in pixels, still grabs it. */
const GRAB = 6;
const CHIP_HEIGHT = 18;
const FONT = "12px system-ui, sans-serif";

/**
 * The risk and reward zones, from the open to the close. The entry is fixed; the stop and the
 * target can be dragged (see `attachRrDrag`).
 */
export class RrPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private state: RrState = {
    levels: null,
    span: null,
    size: 0,
    decimals: 2,
    masked: false,
  };
  private preview: RrLevels | null = null;
  private active: Handle | null = null;
  private hovered = false;
  private readonly view: IPrimitivePaneView;
  private readonly axis: ISeriesPrimitiveAxisView[];

  constructor(private readonly colors: ChartColors) {
    const renderer: IPrimitivePaneRenderer = {
      drawBackground: (target) =>
        target.useMediaCoordinateSpace(({ context }) => this.drawZones(context)),
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context, mediaSize }) =>
          this.drawLines(context, mediaSize.width),
        ),
    };
    this.view = { zOrder: () => "normal", renderer: () => renderer };
    // The stop's and the target's prices sit on the price axis, in their own colors.
    this.axis = (["stop", "target"] as const).map((handle) => {
      const price = () => this.shown()?.[handle];
      return {
        coordinate: () => {
          const value = price();
          return (value === undefined ? null : this.param?.series.priceToCoordinate(value)) ?? 0;
        },
        text: () => price()?.toFixed(this.state.decimals) ?? "",
        textColor: () => (handle === "stop" ? STOP_TEXT : TARGET_TEXT),
        backColor: () => (handle === "stop" ? STOP_COLOR : TARGET_COLOR),
        visible: () => price() !== undefined,
      };
    });
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
  }

  detached() {
    this.param = null;
  }

  /** New values from the journal: anything shown while dragging is replaced by them. */
  setState(state: RrState) {
    this.state = state;
    this.preview = null;
    this.param?.requestUpdate();
  }

  /** The levels as drawn now, which is the drag while there is one. */
  shown(): RrLevels | null {
    return this.preview ?? this.state.levels;
  }

  /** The levels from the journal, ignoring a drag in progress. */
  current(): RrLevels | null {
    return this.state.levels;
  }

  setPreview(levels: RrLevels | null, active: Handle | null = this.active) {
    this.preview = levels;
    this.active = levels ? active : null;
    this.param?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axis;
  }

  // Keeps the stop and the target on the price axis even when no candle gets near them.
  autoscaleInfo(): AutoscaleInfo | null {
    const levels = this.state.levels;
    if (!levels) return null;
    return {
      priceRange: {
        minValue: Math.min(levels.entry, levels.stop, levels.target),
        maxValue: Math.max(levels.entry, levels.stop, levels.target),
      },
    };
  }

  /** Whether a pane position is over the tool, for showing its numbers. */
  contains(x: number, y: number): boolean {
    const g = this.geometry();
    if (!g) return false;
    const top = Math.min(g.entry, g.stop, g.target) - GRAB;
    const bottom = Math.max(g.entry, g.stop, g.target) + GRAB;
    return x >= g.x1 - GRAB && x <= g.x2 + GRAB && y >= top && y <= bottom;
  }

  setHovered(hovered: boolean) {
    if (hovered === this.hovered) return;
    this.hovered = hovered;
    this.param?.requestUpdate();
  }

  /** The handle under a pane position, if any. */
  handleAt(x: number, y: number): Handle | null {
    const g = this.geometry();
    if (!g || x < g.x1 - GRAB || x > g.x2 + GRAB) return null;
    const stop = Math.abs(y - g.stop);
    const target = Math.abs(y - g.target);
    if (Math.min(stop, target) > GRAB) return null;
    return stop <= target ? "stop" : "target";
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const handle = this.handleAt(x, y);
    return handle ? { cursorStyle: "ns-resize", externalId: `rr-${handle}`, zOrder: "top" } : null;
  }

  private geometry(): Geometry | null {
    const levels = this.shown();
    const { span } = this.state;
    if (!this.param || !levels || !span) return null;
    const { chart, series } = this.param;
    const x1 = chart.timeScale().timeToCoordinate(span.from as UTCTimestamp);
    const x2 = chart.timeScale().timeToCoordinate(span.to as UTCTimestamp);
    const entry = series.priceToCoordinate(levels.entry);
    const stop = series.priceToCoordinate(levels.stop);
    const target = series.priceToCoordinate(levels.target);
    if (x1 === null || x2 === null || entry === null || stop === null || target === null) {
      return null;
    }
    return { x1, x2: Math.max(x2, x1 + 12), entry, stop, target };
  }

  private drawZones(ctx: CanvasRenderingContext2D) {
    const g = this.geometry();
    if (!g) return;
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = STOP_COLOR;
    ctx.fillRect(g.x1, Math.min(g.entry, g.stop), g.x2 - g.x1, Math.abs(g.stop - g.entry));
    ctx.fillStyle = TARGET_COLOR;
    ctx.fillRect(g.x1, Math.min(g.entry, g.target), g.x2 - g.x1, Math.abs(g.target - g.entry));
    ctx.restore();
  }

  private drawLines(ctx: CanvasRenderingContext2D, width: number) {
    const g = this.geometry();
    const levels = this.shown();
    if (!g || !levels) return;
    const { size, decimals, masked } = this.state;
    const { muted } = this.colors;

    const line = (y: number, color: string, dashed: boolean, lineWidth: number) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(g.x1, y);
      ctx.lineTo(g.x2, y);
      ctx.stroke();
      ctx.restore();
    };
    line(g.entry, muted, false, 1);
    line(g.stop, STOP_COLOR, levels.stopDerived, 1.5);
    line(g.target, TARGET_COLOR, levels.targetDerived, 1.5);

    // The grips at the right end show what can be dragged.
    for (const [handle, y, color] of [
      ["stop", g.stop, STOP_COLOR],
      ["target", g.target, TARGET_COLOR],
    ] as const) {
      ctx.save();
      ctx.fillStyle = color;
      ctx.strokeStyle = this.colors.background;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(g.x2, y, this.active === handle ? 6.5 : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // The numbers show only while the pointer is over the tool or a handle is dragged.
    if (!this.hovered && !this.active) return;
    const text = (handle: Handle) => {
      const label = labelLevel(levels, handle, size, decimals, masked);
      const derived = handle === "stop" ? levels.stopDerived : levels.targetDerived;
      const name = handle === "stop" ? "SL" : "TP";
      return `${name}  ${label.distance}  ${label.amount}${derived ? "  est." : ""}`;
    };
    const chips = [
      { text: text("stop"), y: g.stop, color: STOP_COLOR, ink: STOP_TEXT },
      { text: text("target"), y: g.target, color: TARGET_COLOR, ink: TARGET_TEXT },
      { text: `RR ${levels.rr.toFixed(2)}`, y: g.entry, color: muted, ink: "#ffffff" },
    ];
    const ys = spreadLabels(
      chips.map((chip) => chip.y),
      CHIP_HEIGHT + 2,
    );
    ctx.save();
    ctx.font = FONT;
    chips.forEach((chip, index) => {
      const w = ctx.measureText(chip.text).width + 12;
      // To the right of the tool, past the grips; on the left of it when there is no room.
      const right = g.x2 + 14;
      const x = right + w <= width - 4 ? right : Math.max(g.x1 - w - 14, 4);
      const top = (ys[index] ?? chip.y) - CHIP_HEIGHT / 2;
      ctx.fillStyle = chip.color;
      ctx.beginPath();
      ctx.roundRect(x, top, w, CHIP_HEIGHT, 3);
      ctx.fill();
      ctx.fillStyle = chip.ink;
      ctx.textBaseline = "middle";
      ctx.fillText(chip.text, x + 6, top + CHIP_HEIGHT / 2 + 0.5);
    });
    ctx.restore();
  }
}

export type DragContext = { decimals: number; ratioIsManual: boolean };

/**
 * Lets the stop and target be dragged. The mouse press is taken before the chart sees it, so
 * the chart doesn't pan, and it is given back on release. The edit is sent once, on release.
 * Escape drops the drag.
 */
export function attachRrDrag(options: {
  chart: IChartApi;
  series: ISeriesApi<"Candlestick">;
  tool: RrPrimitive;
  context: () => DragContext;
  onCommit: (changes: Drag["changes"]) => void;
}): () => void {
  const { chart, series, tool, context, onCommit } = options;
  const element = chart.chartElement();
  let stopDragging: (() => void) | null = null;

  const press = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const box = element.getBoundingClientRect();
    const handle = tool.handleAt(event.clientX - box.left, event.clientY - box.top);
    const levels = tool.current();
    if (!handle || !levels) return;
    event.stopPropagation();
    event.preventDefault();
    chart.applyOptions({ handleScroll: false, handleScale: false });
    tool.setPreview(levels, handle);

    let last: Drag | null = null;
    const move = (moveEvent: MouseEvent) => {
      const price = series.coordinateToPrice(
        moveEvent.clientY - element.getBoundingClientRect().top,
      );
      if (price === null) return;
      const { decimals, ratioIsManual } = context();
      last = dragHandle(levels, handle, price, decimals, ratioIsManual);
      tool.setPreview(last.levels, handle);
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", release);
      window.removeEventListener("keydown", key, true);
      stopDragging = null;
      chart.applyOptions({ handleScroll: true, handleScale: true });
      // A click that never moved the line saves nothing.
      if (commit && last && last.levels[handle] !== levels[handle]) {
        onCommit(last.changes);
        // The preview stays until the journal's own values arrive and replace it.
        tool.setPreview(last.levels, null);
      } else {
        tool.setPreview(null);
      }
    };
    const release = () => finish(true);
    const key = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.stopPropagation();
      finish(false);
    };
    stopDragging = () => finish(false);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", release);
    window.addEventListener("keydown", key, true);
  };

  const hover = (event: MouseEvent) => {
    const box = element.getBoundingClientRect();
    tool.setHovered(tool.contains(event.clientX - box.left, event.clientY - box.top));
  };
  const leave = () => tool.setHovered(false);

  element.addEventListener("mousedown", press, true);
  element.addEventListener("mousemove", hover);
  element.addEventListener("mouseleave", leave);
  return () => {
    element.removeEventListener("mousedown", press, true);
    element.removeEventListener("mousemove", hover);
    element.removeEventListener("mouseleave", leave);
    stopDragging?.();
  };
}
