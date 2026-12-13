import { CrosshairMode, type IChartApi, type ISeriesApi } from "lightweight-charts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  attachCursorTools,
  type Measure,
  type MeasurePrimitive,
  measureLabel,
  nearestPrice,
} from "@/features/chart/measureTool";

const at = (from: number, to: number): Measure => ({
  from: { time: 0, price: from },
  to: { time: 60, price: to },
});

test.each([
  ["a rise", at(95_000, 96_250.5), 1, "+1,250.5 (+1.32%)"],
  ["a fall", at(200, 150), 2, "-50.00 (-25.00%)"],
  ["no move", at(100, 100), 2, "0.00 (0.00%)"],
  ["a fall too small to show", at(100, 99.999), 2, "0.00 (0.00%)"],
])("the label of %s", (_case, measure, decimals, expected) => {
  expect(measureLabel(measure, decimals)).toBe(expected);
});

// One pixel per unit of price, with 200 at the top.
const toY = (price: number) => 200 - price;
const CANDLE = { time: 60, open: 100, high: 130, low: 90, close: 120 };

test.each([
  ["above the high", 40, 130],
  ["just under the close", 85, 120],
  ["near the open", 98, 100],
  ["below the low", 190, 90],
])("a point %s snaps to the nearest of the four prices", (_case, y, expected) => {
  expect(nearestPrice(CANDLE, y, toY)).toBe(expected);
});

let element: HTMLDivElement;
let shown: Measure | null;
let applyOptions: ReturnType<typeof vi.fn>;
let tools: ReturnType<typeof attachCursorTools>;

// Candles 10 pixels apart, so x = 10 is the second of them.
const CANDLES = [0, 60, 120].map((time) => ({ ...CANDLE, time }));

beforeEach(() => {
  element = document.body.appendChild(document.createElement("div"));
  shown = null;
  applyOptions = vi.fn();
  const chart = {
    chartElement: () => element,
    applyOptions,
    paneSize: () => ({ width: 300, height: 200 }),
    timeScale: () => ({ coordinateToLogical: (x: number) => x / 10 }),
  } as unknown as IChartApi;
  const series = {
    data: () => CANDLES,
    priceToCoordinate: toY,
    coordinateToPrice: (y: number) => 200 - y,
  } as unknown as ISeriesApi<"Candlestick">;
  const tool = {
    setMeasure: (measure: Measure | null) => {
      shown = measure;
    },
    current: () => shown,
  } as unknown as MeasurePrimitive;
  tools = attachCursorTools({ chart, series, tool });
});

afterEach(() => {
  tools.detach();
  element.remove();
});

function mouse(type: string, x: number, y: number, keys: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    ...keys,
  });
  element.dispatchEvent(event);
  return event;
}

const key = (type: "keydown" | "keyup", name: string) =>
  window.dispatchEvent(new KeyboardEvent(type, { key: name }));

function click(x: number, y: number, keys: MouseEventInit = {}) {
  mouse("mousedown", x, y, keys);
  mouse("mouseup", x, y, keys);
}

const points = (from: [number, number], to: [number, number]) => ({
  from: { time: from[0], price: from[1] },
  to: { time: to[0], price: to[1] },
});

test("shift-click starts, a click ends and the next click removes it", () => {
  click(0, 100, { shiftKey: true });
  mouse("mousemove", 10, 80);
  expect(shown).toEqual(points([0, 100], [60, 120]));

  click(20, 50);
  mouse("mousemove", 0, 10);
  expect(shown).toEqual(points([0, 100], [120, 150]));

  click(10, 10);
  expect(shown).toBeNull();
});

test("a plain click does not measure", () => {
  click(10, 100);
  mouse("mousemove", 20, 50);
  expect(shown).toBeNull();
});

test("dragging the chart keeps a finished measurement", () => {
  click(0, 100, { shiftKey: true });
  click(20, 50);

  mouse("mousedown", 100, 100);
  mouse("mouseup", 160, 100);

  expect(shown).not.toBeNull();
});

test("the presses that measure are kept from the chart and the RR drag", () => {
  const later = vi.fn();
  element.addEventListener("mousedown", later, true);

  const start = mouse("mousedown", 0, 100, { shiftKey: true });
  const end = mouse("mousedown", 20, 50);
  expect([start.defaultPrevented, end.defaultPrevented]).toEqual([true, true]);
  expect(later).not.toHaveBeenCalled();

  mouse("mousedown", 30, 50);
  expect(later).toHaveBeenCalledOnce();
});

test("Escape drops a measurement being made, but not a finished one", () => {
  click(0, 100, { shiftKey: true });
  key("keydown", "Escape");
  expect(shown).toBeNull();

  click(0, 100, { shiftKey: true });
  click(20, 50);
  key("keydown", "Escape");
  expect(shown).not.toBeNull();
});

const modes = () => applyOptions.mock.calls.map(([options]) => options.crosshair.mode);

test("Ctrl holds the crosshair and the measured points to the candle", () => {
  click(0, 72, { shiftKey: true, ctrlKey: true });
  mouse("mousemove", 10, 95);
  expect(shown).toEqual(points([0, 130], [60, 105]));

  key("keydown", "Control");
  expect(shown).toEqual(points([0, 130], [60, 100]));
  key("keyup", "Control");
  expect(shown).toEqual(points([0, 130], [60, 105]));

  expect(modes()).toEqual([CrosshairMode.MagnetOHLC, CrosshairMode.Normal]);
});

test("losing the window lets go of Ctrl", () => {
  key("keydown", "Control");
  window.dispatchEvent(new Event("blur"));
  expect(modes()).toEqual([CrosshairMode.MagnetOHLC, CrosshairMode.Normal]);
});
