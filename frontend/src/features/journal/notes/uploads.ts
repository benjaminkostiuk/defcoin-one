// Where a screenshot will go while it uploads. The placeholder is drawn over the document and is
// never part of it, so it can't be saved.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

export const MAX_IMAGE_BYTES = 8_000_000;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** Why a file can't be uploaded, or null when it can. The server checks again. */
export function refusal(file: File): string | null {
  if (!IMAGE_TYPES.includes(file.type)) return "Only PNG, JPEG, GIF and WebP images are accepted";
  if (file.size > MAX_IMAGE_BYTES) return "An image can be at most 8 MB";
  return null;
}

type Upload = { id: number; at: number };

export const startUpload = StateEffect.define<Upload>();
export const endUpload = StateEffect.define<number>();

class Placeholder extends WidgetType {
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-uploading";
    span.setAttribute("role", "status");
    span.textContent = "Uploading image…";
    return span;
  }
}

export const uploads = StateField.define<Upload[]>({
  create: () => [],
  update(value, transaction) {
    let next = value.map(({ id, at }) => ({ id, at: transaction.changes.mapPos(at, 1) }));
    for (const effect of transaction.effects) {
      if (effect.is(startUpload)) next = [...next, effect.value];
      if (effect.is(endUpload)) next = next.filter(({ id }) => id !== effect.value);
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) =>
      Decoration.set(
        value.map(({ at }) => Decoration.widget({ widget: new Placeholder(), side: 1 }).range(at)),
        true,
      ),
    ),
});

/** The change that puts an image on a line of its own at `at`. */
export function insertion(text: string, at: number, url: string) {
  const before = at > 0 && text[at - 1] !== "\n" ? "\n" : "";
  const after = text[at] === "\n" ? "" : "\n";
  const insert = `${before}![screenshot](${url})${after}`;
  return { changes: { from: at, insert }, cursor: at + insert.length + (after ? 0 : 1) };
}
