/** Fixed colors for the candles and the RR tool, which don't follow the theme. */
export const CANDLE_UP = "#ffffff";
export const CANDLE_DOWN = "#2962ff";
export const CANDLE_OUTLINE = "#000000";
export const STOP_COLOR = "#2962ff";
export const TARGET_COLOR = "#b2b5be";
// The grey target is too light for white text.
export const STOP_TEXT = "#ffffff";
export const TARGET_TEXT = "#000000";

export type ChartColors = {
  /** Buys, and the theme's win color. The arrows use these. */
  up: string;
  /** Sells, and the theme's loss color. */
  down: string;
  text: string;
  muted: string;
  grid: string;
  background: string;
};

const FALLBACK: Record<string, string> = {
  "--win": "#15803d",
  "--loss": "#b91c1c",
  "--foreground": "#111827",
  "--muted-foreground": "#6b7280",
  "--border": "#e5e7eb",
  "--background": "#ffffff",
};

let canvas: CanvasRenderingContext2D | null = null;

/** The chart library reads plain colors only, and our theme uses oklch: let the browser convert. */
function toRgb(color: string): string {
  canvas ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return color;
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 255] = canvas.getImageData(0, 0, 1, 1).data;
  return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a / 255})`;
}

/** The theme's colors as the chart can use them. */
export function readColors(element: HTMLElement): ChartColors {
  const style = getComputedStyle(element);
  const read = (name: string) => toRgb(style.getPropertyValue(name).trim() || FALLBACK[name] || "");
  return {
    up: read("--win"),
    down: read("--loss"),
    text: read("--foreground"),
    muted: read("--muted-foreground"),
    grid: read("--border"),
    background: read("--background"),
  };
}
