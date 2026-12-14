// Changing a value straight in the table, without opening the trade.
import { RotateCcw } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { TradeRow } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { toasts } from "@/components/ui/toast";
import {
  FIELD_LABELS,
  isMoney,
  latest,
  type NumberField,
  numberChange,
  numberOf,
  targetOf,
  unsavedOf,
} from "@/features/journal/fields";
import { useEntry, useSaveQueue } from "@/features/journal/JournalProvider";
import { StrategyInput } from "@/features/journal/StrategyInput";
import type { Changes, Field } from "@/features/journal/saveQueue";
import type { Editor, TradeColumn } from "@/features/trades/columns";
import { useMasked } from "@/lib/mask";

export type OpenTrade = (id: string, focusNotes?: boolean) => void;
export const OpenTradeContext = createContext<OpenTrade>(() => {});

const TRIGGER =
  "block w-full min-w-16 cursor-text rounded-md border border-transparent px-1.5 py-0.5 [text-align:inherit] hover:border-input hover:bg-background focus-visible:border-ring focus-visible:outline-none";

type CellProps = {
  trade: TradeRow;
  changes: Changes;
  label: string;
  children: ReactNode;
};

/** Queue one cell's change and say so once it is saved. */
function useSaveCell(trade: TradeRow) {
  const queue = useSaveQueue();
  return (field: Field, value: Changes[Field]) =>
    queue.edit(targetOf(trade), { [field]: value }, { announce: FIELD_LABELS[field] });
}

/** What a cell shows until you start editing it. Takes the focus back after a keyboard edit. */
function Shown({
  label,
  restore,
  onClick,
  children,
}: {
  label: string;
  restore: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (restore) button.current?.focus();
  }, [restore]);
  return (
    <button
      ref={button}
      type="button"
      className={TRIGGER}
      aria-label={`Edit ${label}`}
      aria-describedby={id}
      onClick={onClick}
    >
      <span id={id}>{children}</span>
    </button>
  );
}

/** The state shared by the inline editors: the text while editing, and how it ends. */
function useDraft() {
  const [draft, setDraft] = useState<string | null>(null);
  const [restore, setRestore] = useState(false);
  // Closing the editor can blur it once more; that must not save again.
  const editing = useRef(false);
  return {
    draft,
    restore,
    editing,
    setDraft,
    start: (value: string) => {
      editing.current = true;
      setRestore(false);
      setDraft(value);
    },
    finish: (byKeyboard: boolean) => {
      editing.current = false;
      setRestore(byKeyboard);
      setDraft(null);
    },
  };
}

const focusAndSelect = (input: HTMLInputElement | null) => {
  input?.focus();
  input?.select();
};

function NumberCell({
  trade,
  changes,
  label,
  field,
  children,
}: CellProps & { field: NumberField }) {
  const save = useSaveCell(trade);
  const { draft, restore, editing, setDraft, start, finish } = useDraft();
  const [error, setError] = useState<string | null>(null);
  const { value, source } = numberOf(trade, changes, field);
  const focus = useCallback(focusAndSelect, []);

  if (draft === null) {
    return (
      <Shown
        label={label}
        restore={restore}
        onClick={() => {
          setError(null);
          start(value ?? "");
        }}
      >
        {children}
      </Shown>
    );
  }

  const commit = () => {
    const outcome = numberChange(field, draft, value, source === "manual");
    if (outcome.change !== undefined) save(field, outcome.change);
    return outcome.error;
  };

  return (
    <div className="flex items-center justify-end gap-1">
      {source === "manual" && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Reset ${label} to automatic`}
          title="Reset to automatic"
          // Keeps the input focused, so pressing this doesn't save the text first.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            save(field, null);
            finish(true);
          }}
        >
          <RotateCcw aria-hidden />
        </Button>
      )}
      <Input
        ref={focus}
        aria-label={label}
        aria-invalid={error !== null}
        title={error ?? undefined}
        inputMode="decimal"
        autoComplete="off"
        className="h-7 w-28 text-right tabular-nums"
        value={draft}
        onChange={(event) => {
          setError(null);
          setDraft(event.target.value);
        }}
        onBlur={() => {
          if (!editing.current) return;
          const problem = commit();
          if (problem) toasts.add({ title: `${problem}. ${label} wasn't saved.`, type: "error" });
          finish(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") finish(true);
          if (event.key !== "Enter") return;
          const problem = commit();
          if (problem) setError(problem);
          else finish(true);
        }}
      />
      {error && (
        <span role="alert" className="sr-only">
          {error}
        </span>
      )}
    </div>
  );
}

function StrategyCell({ trade, changes, label, children }: CellProps) {
  const save = useSaveCell(trade);
  const { draft, restore, editing, setDraft, start, finish } = useDraft();
  const value = ("strategy" in changes ? changes.strategy : trade.strategy) ?? "";
  const focus = useCallback(focusAndSelect, []);

  if (draft === null) {
    return (
      <Shown label={label} restore={restore} onClick={() => start(value)}>
        {children}
      </Shown>
    );
  }

  const commit = (text: string, byKeyboard: boolean) => {
    if (!editing.current) return;
    if (text.trim() !== value) save("strategy", text.trim());
    finish(byKeyboard);
  };

  return (
    <StrategyInput
      ref={focus}
      aria-label={label}
      className="h-7 min-w-40"
      value={draft}
      onChange={setDraft}
      onPick={(next) => commit(next, true)}
      onBlur={() => commit(draft, false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") finish(true);
        // With a suggestion highlighted, Enter picks it instead.
        if (event.key === "Enter" && !event.currentTarget.getAttribute("aria-activedescendant")) {
          commit(draft, true);
        }
      }}
    />
  );
}

function TextCell({
  trade,
  changes,
  label,
  field,
  children,
}: CellProps & { field: "went_well" | "mistakes" }) {
  const save = useSaveCell(trade);
  const [draft, setDraft] = useState<string | null>(null);
  const value = (field in changes ? changes[field] : trade[field]) ?? "";

  const close = (keep: boolean) => {
    if (keep && draft !== null && draft !== value) save(field, draft);
    setDraft(null);
  };

  return (
    <Popover
      open={draft !== null}
      onOpenChange={(open, details) => {
        if (open) setDraft(value);
        // Escape drops what was typed; clicking away keeps it.
        else close(details.reason !== "escape-key");
      }}
    >
      <PopoverTrigger className={TRIGGER} aria-label={`Edit ${label}`}>
        {children}
      </PopoverTrigger>
      <PopoverContent className="w-96">
        <Textarea
          aria-label={label}
          maxLength={10_000}
          className="max-h-72 min-h-28"
          value={draft ?? ""}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) close(true);
          }}
        />
        <p className="text-muted-foreground text-xs">
          Click away or press Ctrl+Enter to save. Escape cancels.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function OutcomeCell({ trade, changes, label, children }: CellProps) {
  const save = useSaveCell(trade);
  const forced =
    "force_breakeven" in changes ? Boolean(changes.force_breakeven) : trade.force_breakeven;
  return (
    <DropdownMenu>
      {/* A choice, not a text box, so no input outline: just the tag, with a pointer. */}
      <DropdownMenuTrigger
        className="inline-flex cursor-pointer items-center rounded-md focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={`Edit ${label}`}
      >
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="w-40">
        <DropdownMenuRadioGroup
          value={forced ? "breakeven" : "auto"}
          onValueChange={(next) => {
            const breakeven = next === "breakeven";
            if (breakeven !== forced) save("force_breakeven", breakeven ? true : null);
          }}
        >
          <DropdownMenuRadioItem value="auto" closeOnClick>
            Automatic
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="breakeven" closeOnClick>
            Break-even
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function EditableCell({
  trade,
  column,
}: {
  trade: TradeRow;
  column: TradeColumn & { edit: Editor };
}) {
  const open = useContext(OpenTradeContext);
  const masked = useMasked();
  const entry = useEntry(trade.id);
  const current = latest(trade, entry);
  const changes = unsavedOf(entry);
  const { edit } = column;
  const field: Field | null =
    edit.kind === "number" || edit.kind === "text"
      ? edit.field
      : edit.kind === "outcome"
        ? "force_breakeven"
        : edit.kind === "strategy"
          ? "strategy"
          : null;

  // Until the server answers, show what was typed rather than the old value.
  const waiting = field !== null && field in changes;
  const typed = waiting ? changes[field] : null;
  const children =
    waiting && typeof typed === "string" && typed !== "" ? (
      <span className="block max-w-56 truncate text-muted-foreground italic">{typed}</span>
    ) : waiting ? (
      <span className="text-muted-foreground italic">Saving…</span>
    ) : (
      column.cell(current)
    );
  const props = { trade: current, changes, label: column.label, children };

  // A hidden amount can't be edited: the editor, or what was just typed, would show it.
  if (masked && field !== null && isMoney(field)) return column.cell(current);

  switch (edit.kind) {
    case "number":
      return <NumberCell {...props} field={edit.field} />;
    case "text":
      return <TextCell {...props} field={edit.field} />;
    case "strategy":
      return <StrategyCell {...props} />;
    case "outcome":
      return <OutcomeCell {...props} />;
    case "notes":
      // A preview can't be edited without losing the formatting and images.
      return (
        <button
          type="button"
          className={TRIGGER}
          aria-label="Edit Notes"
          onClick={() => open(trade.id, true)}
        >
          {column.cell(current)}
        </button>
      );
  }
}
