import { markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, test, vi } from "vitest";
import { imageSize, livePreview, setFocused } from "@/features/journal/notes/livePreview";
import { insertion, refusal } from "@/features/journal/notes/uploads";

const IMAGE = "/api/v1/images/3f2b8c1e-5a4d-4f6b-9c7e-1d2a3b4c5d6e";

let view: EditorView | undefined;
afterEach(() => view?.destroy());

function editor(doc: string) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: [markdownLanguage, livePreview],
    }),
  });
  return view;
}

const lines = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent);

/** Put the cursor on a line, as clicking into it would. */
const focusLine = (view: EditorView, number: number) =>
  view.dispatch({
    selection: { anchor: view.state.doc.line(number).from },
    effects: setFocused.of(true),
  });

const NOTE = [
  "## Setup",
  "Waited for the **retest** of *the* ~~high~~ `low`",
  "- stop under the low",
  "> patience",
  "[plan](https://example.com/plan)",
].join("\n");

const RENDERED = [
  "Setup",
  "Waited for the retest of the high low",
  "• stop under the low",
  "patience",
  "plan",
];

describe("live preview", () => {
  test("renders every line when the editor isn't focused", () => {
    expect(lines(editor(NOTE))).toEqual(RENDERED);
  });

  test.each([1, 2, 3, 4, 5])("shows the symbols on line %i only", (number) => {
    const view = editor(NOTE);
    focusLine(view, number);

    const expected = RENDERED.map((line, index) =>
      index === number - 1 ? NOTE.split("\n")[index] : line,
    );
    expect(lines(view)).toEqual(expected);

    view.dispatch({ effects: setFocused.of(false) });
    expect(lines(view)).toEqual(RENDERED);
  });

  test("shows the symbols on every line of a selection", () => {
    const view = editor("**a**\n**b**\n**c**");
    view.dispatch({ selection: { anchor: 0, head: 7 }, effects: setFocused.of(true) });

    expect(lines(view)).toEqual(["**a**", "**b**", "c"]);
  });

  test("never changes the text itself", () => {
    const view = editor(NOTE);
    focusLine(view, 2);
    view.dispatch({ effects: setFocused.of(false) });

    expect(view.state.doc.toString()).toBe(NOTE);
  });

  test("draws an uploaded image, and keeps it while its line is edited", () => {
    const view = editor(`before\n![screenshot](${IMAGE})`);
    const image = view.contentDOM.querySelector(".cm-md-image img");

    expect(image?.getAttribute("src")).toBe(IMAGE);
    expect(lines(view)).toEqual(["before", ""]);

    focusLine(view, 2);

    expect(lines(view)).toEqual(["before", `![screenshot](${IMAGE})`]);
    // The same element, so the picture isn't fetched again.
    expect(view.contentDOM.querySelector(".cm-md-image img")).toBe(image);
  });

  test.each([
    "![x](https://example.com/tracker.png)",
    "![x](/api/v1/images/../connections)",
    "![x](data:image/png;base64,AAAA)",
    '<img src="https://example.com/x.png" onerror="alert(1)">',
    "<script>alert(1)</script>",
    "[click](javascript:alert(1))",
    "[click](data:text/html,x)",
  ])("leaves %j as plain text", (text) => {
    const view = editor(text);

    expect(lines(view)).toEqual([text]);
    expect(view.contentDOM.querySelector("img, script, a, [data-href]")).toBeNull();
  });

  test("opens a link in a new tab only while its symbols are hidden", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const view = editor("[plan](https://example.com/plan)\nsecond");
    const press = () =>
      view.contentDOM
        .querySelector(".cm-md-link")
        ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));

    press();
    expect(open).toHaveBeenCalledWith("https://example.com/plan", "_blank", "noopener,noreferrer");

    focusLine(view, 1);
    expect(view.contentDOM.querySelector("[data-href]")).toBeNull();
    open.mockRestore();
  });
});

describe("resizing an image", () => {
  test.each([
    ["screenshot", "screenshot", null],
    ["screenshot|420", "screenshot", 420],
    ["|90", "", 90],
    ["a|b", "a|b", null],
  ])("reads %j", (label, alt, width) => {
    expect(imageSize(label)).toEqual({ alt, width });
  });

  /** Drag the corner of a 300px image in a 600px editor. */
  function drag(view: EditorView, by: number, end = "pointerup") {
    const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-image img");
    const handle = view.contentDOM.querySelector(".cm-md-resize");
    const line = handle?.closest(".cm-line");
    if (!image || !handle || !line) throw new Error("No image to drag");
    Object.defineProperty(line, "clientWidth", { value: 600, configurable: true });
    image.getBoundingClientRect = () => ({ width: 300 }) as DOMRect;
    const pointer = (type: string, clientX: number) =>
      new MouseEvent(type, { clientX, bubbles: true, cancelable: true });
    handle.dispatchEvent(pointer("pointerdown", 500));
    if (by !== 0) window.dispatchEvent(pointer("pointermove", 500 + by));
    window.dispatchEvent(pointer(end, 500 + by));
    return image;
  }

  test.each([
    ["screenshot", 100, "screenshot|400"],
    ["screenshot|300", -50, "screenshot|250"],
    // No wider than the editor (600 less the line's padding), and still big enough to grab.
    ["screenshot", 5000, "screenshot|592"],
    ["screenshot", -5000, "screenshot|80"],
    ["screenshot", 0, "screenshot"],
  ])("from %j by %i writes %j", (label, by, expected) => {
    const view = editor(`before\n![${label}](${IMAGE})\nafter`);
    const image = view.contentDOM.querySelector(".cm-md-image img");

    drag(view, by);

    expect(view.state.doc.toString()).toBe(`before\n![${expected}](${IMAGE})\nafter`);
    // The same element at its new size, so nothing is fetched again.
    expect(view.contentDOM.querySelector(".cm-md-image img")).toBe(image);
  });

  test("shows the stored width", () => {
    const view = editor(`![screenshot|420](${IMAGE})`);
    const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-image img");

    expect(image?.style.width).toBe("420px");
    expect(image?.alt).toBe("screenshot");
  });

  test("resizes the image being dragged when two share a line", () => {
    const view = editor(`![a](${IMAGE})![b](${IMAGE})`);

    drag(view, 100);

    expect(view.state.doc.toString()).toBe(`![a|400](${IMAGE})![b](${IMAGE})`);
  });

  test("changes nothing when the drag is cancelled", () => {
    const view = editor(`![screenshot](${IMAGE})`);

    const image = drag(view, 100, "pointercancel");

    expect(view.state.doc.toString()).toBe(`![screenshot](${IMAGE})`);
    expect(image.style.width).toBe("");
  });
});

describe("screenshots", () => {
  const file = (type: string, size: number) =>
    Object.defineProperty(new File(["x"], "shot", { type }), "size", { value: size });

  test.each([
    ["image/png", 8_000_000, null],
    ["image/webp", 10, null],
    ["image/png", 8_000_001, "An image can be at most 8 MB"],
    ["image/svg+xml", 10, "Only PNG, JPEG, GIF and WebP images are accepted"],
  ])("%s of %i bytes", (type, size, expected) => {
    expect(refusal(file(type, size))).toBe(expected);
  });

  test.each([
    ["", 0, "![screenshot](u)\n"],
    ["text", 4, "text\n![screenshot](u)\n"],
    ["a\n\nb", 2, "a\n![screenshot](u)\nb"],
    ["ab", 1, "a\n![screenshot](u)\nb"],
  ])("goes on a line of its own in %j at %i", (text, at, expected) => {
    const state = EditorState.create({ doc: text });
    const { changes, cursor } = insertion(text, at, "u");
    const next = state.update({ changes, selection: { anchor: cursor } }).state;

    expect(next.doc.toString()).toBe(expected);
  });
});
