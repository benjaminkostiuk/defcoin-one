// Obsidian-style live preview. The document is always the Markdown you typed; these decorations
// only change how it looks. Symbols show on the lines with the cursor and are hidden elsewhere.
// Nothing from the text is ever turned into HTML, so pasted markup stays text.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, Facet, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

// The only images drawn: screenshots uploaded to this app.
const OWN_IMAGE =
  /^\/api\/v1\/images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

export const isOwnImage = (url: string) => OWN_IMAGE.test(url);
export const isSafeLink = (url: string) => SAFE_LINK.test(url);

/** What to do when a drawn image is clicked. */
export const openImage = Facet.define<(src: string) => void, (src: string) => void>({
  combine: (values) => values[0] ?? (() => {}),
});

export const setFocused = StateEffect.define<boolean>();

// A chosen width is written after the description, as Obsidian does: ![screenshot|420](…).
const SIZE = /\|(\d{1,5})$/;
const SMALLEST = 80;

/** The description and chosen width of an image, from the text between its brackets. */
export function imageSize(label: string): { alt: string; width: number | null } {
  const size = SIZE.exec(label);
  if (!size) return { alt: label, width: null };
  return { alt: label.slice(0, size.index), width: Number(size[1]) };
}

function show(image: HTMLImageElement, label: string) {
  const { alt, width } = imageSize(label);
  image.alt = alt;
  image.style.width = width === null ? "" : `${width}px`;
  // A chosen size may be taller than the usual limit.
  image.style.maxHeight = width === null ? "" : "none";
}

/** Write a width into the Markdown of the image that ends at `end`. */
function saveWidth(view: EditorView, end: number, width: number) {
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(end, -1);
  while (node && node.name !== "Image") node = node.parent;
  const [open, close] = node?.getChildren("LinkMark") ?? [];
  if (!open || !close) return;
  const { alt } = imageSize(view.state.sliceDoc(open.to, close.from));
  view.dispatch({
    changes: { from: open.to, to: close.from, insert: `${alt}|${width}` },
    userEvent: "input.resize",
  });
}

/** Follow the pointer from the corner, then keep the width it was left at. */
function resize(view: EditorView, box: HTMLElement, image: HTMLImageElement, start: PointerEvent) {
  const line = box.closest<HTMLElement>(".cm-line");
  if (!line || start.button !== 0) return;
  // Keeps the cursor and focus where they are, and stops text being selected.
  start.preventDefault();
  const { paddingLeft, paddingRight } = getComputedStyle(line);
  // As wide as the editor and no wider.
  const widest =
    line.clientWidth -
    (Number.parseFloat(paddingLeft) || 0) -
    (Number.parseFloat(paddingRight) || 0);
  const from = image.getBoundingClientRect().width;
  const before = { width: image.style.width, maxHeight: image.style.maxHeight };
  let width: number | null = null;

  const move = (event: PointerEvent) => {
    const wanted = from + event.clientX - start.clientX;
    width = Math.round(Math.min(widest, Math.max(SMALLEST, wanted)));
    image.style.width = `${width}px`;
    image.style.maxHeight = "none";
    view.requestMeasure();
  };
  const stop = (event: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
    box.classList.remove("cm-md-resizing");
    if (event.type === "pointercancel") Object.assign(image.style, before);
    // A press without a drag changes nothing.
    else if (width !== null && width !== Math.round(from) && box.isConnected) {
      saveWidth(view, view.posAtDOM(box), width);
    }
  };
  box.classList.add("cm-md-resizing");
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly label: string,
  ) {
    super();
  }

  eq(other: ImageWidget) {
    return other.src === this.src && other.label === this.label;
  }

  // A new size or description keeps the element, so the picture isn't fetched again.
  updateDOM(dom: HTMLElement) {
    const image = dom.querySelector("img");
    if (image?.getAttribute("src") !== this.src) return false;
    show(image, this.label);
    return true;
  }

  toDOM(view: EditorView) {
    const open = view.state.facet(openImage);
    const box = document.createElement("span");
    box.className = "cm-md-image cm-md-image-loading";
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", "Enlarge image");
    const image = document.createElement("img");
    image.src = this.src;
    show(image, this.label);
    // The corner that drags. By keyboard, the width is edited in the Markdown instead.
    const handle = document.createElement("span");
    handle.className = "cm-md-resize";
    handle.title = "Drag to resize";
    handle.setAttribute("aria-hidden", "true");
    handle.addEventListener("pointerdown", (event) => resize(view, box, image, event));
    image.addEventListener("load", () => {
      box.classList.remove("cm-md-image-loading");
      view.requestMeasure();
    });
    image.addEventListener("error", () => {
      box.classList.remove("cm-md-image-loading");
      button.disabled = true;
      button.textContent = "Image unavailable";
      handle.remove();
      view.requestMeasure();
    });
    // Without this, pressing the image would move the cursor and reveal its Markdown.
    box.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => open(this.src));
    button.append(image);
    box.append(button, handle);
    return box;
  }

  ignoreEvent() {
    return true;
  }
}

class TextWidget extends WidgetType {
  constructor(
    readonly className: string,
    readonly text: string,
  ) {
    super();
  }

  eq(other: TextWidget) {
    return other.className === this.className && other.text === this.text;
  }

  toDOM() {
    const span = document.createElement("span");
    span.className = this.className;
    span.textContent = this.text;
    return span;
  }
}

const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new TextWidget("cm-md-bullet", "•") });
const rule = Decoration.replace({ widget: new TextWidget("cm-md-rule", "") });

const INLINE: Record<string, string> = {
  StrongEmphasis: "cm-md-strong",
  Emphasis: "cm-md-emphasis",
  Strikethrough: "cm-md-strike",
  InlineCode: "cm-md-code",
};
const MARKS = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark"]);

function decorate(state: EditorState, focused: boolean): DecorationSet {
  const found: Range<Decoration>[] = [];
  const { doc } = state;

  /** Whether a cursor or selection is on any line of this stretch. */
  const revealed = (from: number, to = from) => {
    if (!focused) return false;
    const start = doc.lineAt(from).from;
    const end = doc.lineAt(to).to;
    return state.selection.ranges.some((range) => range.from <= end && range.to >= start);
  };
  const hide = (from: number, to: number, decoration = hidden) => {
    // A replacement may not run over a line break.
    if (to > from && doc.lineAt(from).number === doc.lineAt(to).number) {
      found.push(decoration.range(from, to));
    }
  };
  /** A mark and the space after it, such as "## " or "> ". */
  const hideMark = (mark: SyntaxNode) => {
    const space = doc.sliceString(mark.to, mark.to + 1) === " " ? 1 : 0;
    hide(mark.from, mark.to + space);
  };
  const lines = (from: number, to: number, className: string) => {
    for (let at = from; at <= to; ) {
      const line = doc.lineAt(at);
      found.push(Decoration.line({ class: className }).range(line.from));
      at = line.to + 1;
    }
  };
  const mark = (
    from: number,
    to: number,
    className: string,
    attributes?: Record<string, string>,
  ) => {
    if (to > from) found.push(Decoration.mark({ class: className, attributes }).range(from, to));
  };
  const link = (from: number, to: number, url: string) => {
    // Only a hidden link opens on a click; with the cursor there a click just moves it.
    const attributes: Record<string, string> = { title: url };
    if (!revealed(from, to)) attributes["data-href"] = url;
    mark(from, to, "cm-md-link", attributes);
  };

  const tree = ensureSyntaxTree(state, doc.length, 100) ?? syntaxTree(state);
  tree.iterate({
    enter: ({ node }) => {
      const { name, from, to } = node;
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
      if (heading) {
        lines(from, to, `cm-md-heading cm-md-h${heading[1]}`);
      } else if (name === "HeaderMark") {
        if (!revealed(from)) hideMark(node);
      } else if (name in INLINE) {
        mark(from, to, INLINE[name] as string);
      } else if (MARKS.has(name) && node.parent && node.parent.name in INLINE) {
        if (!revealed(from)) hide(from, to);
      } else if (name === "FencedCode" || name === "CodeBlock") {
        lines(from, to, "cm-md-codeblock");
        if (name === "FencedCode" && !revealed(from, to)) {
          for (let child = node.firstChild; child; child = child.nextSibling) {
            if (child.name === "CodeMark" || child.name === "CodeInfo") hide(child.from, child.to);
          }
        }
      } else if (name === "Blockquote") {
        lines(from, to, "cm-md-quote");
      } else if (name === "QuoteMark") {
        if (!revealed(from)) hideMark(node);
      } else if (name === "ListMark") {
        if (node.parent?.parent?.name === "BulletList" && !revealed(from)) hide(from, to, bullet);
      } else if (name === "HorizontalRule") {
        if (!revealed(from)) hide(from, to, rule);
      } else if (name === "Image" || name === "Link") {
        const url = node.getChild("URL");
        const [open, close] = node.getChildren("LinkMark");
        if (!url || !open || !close) return;
        const address = doc.sliceString(url.from, url.to);
        if (name === "Image") {
          // Any other address stays as the text you typed.
          if (!isOwnImage(address)) return false;
          const label = doc.sliceString(open.to, close.from);
          // The picture stays put whether or not its Markdown shows, so it isn't reloaded.
          found.push(
            Decoration.widget({ widget: new ImageWidget(address, label), side: 1 }).range(to),
          );
          if (!revealed(from, to)) hide(from, to);
          return false;
        }
        if (!isSafeLink(address)) return;
        link(open.to, close.from, address);
        if (!revealed(from, to)) {
          hide(from, open.to);
          hide(close.from, to);
        }
      } else if (name === "URL" && node.parent?.name !== "Link" && node.parent?.name !== "Image") {
        const address = doc.sliceString(from, to);
        if (isSafeLink(address)) link(from, to, address);
      } else if (name === "LinkMark" && node.parent?.name === "Autolink") {
        // The < > around a safe address.
        const address = doc.sliceString(node.parent.from + 1, node.parent.to - 1);
        if (isSafeLink(address) && !revealed(from)) hide(from, to);
      }
      return undefined;
    },
  });
  return Decoration.set(found, true);
}

type Preview = { focused: boolean; decorations: DecorationSet };

const preview = StateField.define<Preview>({
  create: (state) => ({ focused: false, decorations: decorate(state, false) }),
  update(value, transaction) {
    let { focused } = value;
    for (const effect of transaction.effects) {
      if (effect.is(setFocused)) focused = effect.value;
    }
    const changed =
      focused !== value.focused ||
      transaction.docChanged ||
      transaction.selection !== undefined ||
      syntaxTree(transaction.startState) !== syntaxTree(transaction.state);
    return changed ? { focused, decorations: decorate(transaction.state, focused) } : value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

const followLinks = EditorView.domEventHandlers({
  mousedown: (event) => {
    const href = (event.target as HTMLElement).closest<HTMLElement>("[data-href]")?.dataset.href;
    if (!href || event.button !== 0 || !isSafeLink(href)) return false;
    event.preventDefault();
    window.open(href, "_blank", "noopener,noreferrer");
    return true;
  },
});

export const livePreview = [
  preview,
  EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
  followLinks,
];
