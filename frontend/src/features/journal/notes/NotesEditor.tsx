import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
} from "@codemirror/commands";
import { markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { Annotation, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { type Command, EditorView, keymap, placeholder } from "@codemirror/view";
import { useEffect, useRef, useState } from "react";
import { uploadImage } from "@/client/sdk.gen";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { toasts } from "@/components/ui/toast";
import { livePreview, openImage } from "@/features/journal/notes/livePreview";
import { theme } from "@/features/journal/notes/theme";
import {
  endUpload,
  insertion,
  refusal,
  startUpload,
  uploads,
} from "@/features/journal/notes/uploads";
import { ApiError } from "@/lib/api";

// Marks a change that came from outside, which must not be saved back.
const external = Annotation.define<boolean>();

/** Put `before` and `after` around the selection. */
const wrap =
  (before: string, after = before): Command =>
  (view) => {
    view.dispatch(
      view.state.changeByRange((range) => ({
        changes: [
          { from: range.from, insert: before },
          { from: range.to, insert: after },
        ],
        range: EditorSelection.range(range.from + before.length, range.to + before.length),
      })),
    );
    return true;
  };

const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;
/** Tab indents list items only; elsewhere it moves on to the next control as usual. */
const inList =
  (command: Command): Command =>
  (view) => {
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    return LIST_ITEM.test(line.text) && command(view);
  };

const shortcuts = Prec.high(
  keymap.of([
    { key: "Mod-b", run: wrap("**") },
    { key: "Mod-i", run: wrap("*") },
    { key: "Mod-k", run: wrap("[", "](https://)") },
    { key: "Tab", run: inList(indentMore), shift: inList(indentLess) },
  ]),
);

let uploadCount = 0;

export function NotesEditor({
  tradeId,
  value,
  autoFocus,
  onChange,
  onBlur,
  onDetachedUpload,
}: {
  tradeId: string;
  value: string;
  autoFocus?: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
  /** An upload finished after the editor had closed. */
  onDetachedUpload: (url: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [enlarged, setEnlarged] = useState<string | null>(null);

  // The editor is made once; it reaches the current props through this.
  const props = useRef({ value, onChange, onBlur, onDetachedUpload });
  props.current = { value, onChange, onBlur, onDetachedUpload };

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;

    const upload = async (view: EditorView, file: File, at: number) => {
      const problem = refusal(file);
      if (problem) {
        toasts.add({ title: problem, type: "error" });
        return;
      }
      const id = ++uploadCount;
      view.dispatch({ effects: startUpload.of({ id, at }) });
      try {
        const { data } = await uploadImage({
          path: { trade_id: tradeId },
          body: { file },
          throwOnError: true,
        });
        if (editor.current !== view) {
          props.current.onDetachedUpload(data.url);
          return;
        }
        // Where the placeholder is now, after anything typed since.
        const place = view.state.field(uploads).find((pending) => pending.id === id)?.at;
        const end = view.state.doc.length;
        const { changes, cursor } = insertion(view.state.doc.toString(), place ?? end, data.url);
        view.dispatch({ changes, selection: { anchor: cursor }, effects: endUpload.of(id) });
      } catch (error) {
        if (editor.current === view) view.dispatch({ effects: endUpload.of(id) });
        const reason = error instanceof ApiError ? error.message : "Something went wrong";
        toasts.add({ title: `Couldn't upload the image: ${reason}`, type: "error" });
      }
    };

    /** Take over a paste or drop that carries images. */
    const take = (view: EditorView, event: Event, data: DataTransfer | null, at: number) => {
      const files = [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));
      if (files.length === 0) return false;
      event.preventDefault();
      for (const file of files) void upload(view, file, at);
      return true;
    };

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: props.current.value,
        extensions: [
          shortcuts,
          history(),
          // Enter continues a list or quote, ahead of the usual new line.
          keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap]),
          // Not `markdown()`, which would also load HTML, CSS and JavaScript parsers.
          markdownLanguage,
          livePreview,
          uploads,
          openImage.of(setEnlarged),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "Notes", spellcheck: "true" }),
          placeholder("Write in Markdown. Paste or drop screenshots."),
          theme,
          EditorView.domEventHandlers({
            paste: (event, view) => {
              // Copied text can bring a picture of itself along (Word, Excel); keep the text.
              if (event.clipboardData?.getData("text/plain")) return false;
              return take(view, event, event.clipboardData, view.state.selection.main.from);
            },
            drop: (event, view) => {
              const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
              return take(view, event, event.dataTransfer, at ?? view.state.doc.length);
            },
            blur: () => {
              props.current.onBlur();
              return false;
            },
          }),
          EditorView.updateListener.of((update) => {
            const typed = update.transactions.some(
              (transaction) => transaction.docChanged && !transaction.annotation(external),
            );
            if (typed) props.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [tradeId]);

  // Text that changed elsewhere, such as the saved version chosen in a conflict.
  useEffect(() => {
    const view = editor.current;
    if (!view || view.state.doc.toString() === value) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      annotations: external.of(true),
    });
  }, [value]);

  useEffect(() => {
    const view = editor.current;
    if (!autoFocus || !view) return;
    // After the drawer has moved focus to itself.
    const timer = setTimeout(() => {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    }, 50);
    return () => clearTimeout(timer);
  }, [autoFocus]);

  return (
    <>
      <div ref={host} />
      <Dialog open={enlarged !== null} onOpenChange={(open) => !open && setEnlarged(null)}>
        <DialogContent className="w-auto max-w-[95vw] sm:max-w-[95vw]">
          <DialogTitle className="sr-only">Image</DialogTitle>
          {enlarged && (
            <img src={enlarged} alt="" className="max-h-[85vh] max-w-full object-contain" />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
