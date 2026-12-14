import { useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { readTradeQueryKey } from "@/client/@tanstack/react-query.gen";
import type { TradeDetail } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  FIELD_LABELS,
  isMoney,
  latest,
  NUMBER_FIELDS,
  type NumberField,
  numberChange,
  numberOf,
  SOURCE_LABELS,
  type TextField,
  targetOf,
  unsavedOf,
} from "@/features/journal/fields";
import { useSaveQueue } from "@/features/journal/JournalProvider";
import { NotesEditor } from "@/features/journal/notes/NotesEditor";
import { StrategyInput } from "@/features/journal/StrategyInput";
import type { Changes } from "@/features/journal/saveQueue";
import { OUTCOMES } from "@/features/trades/tags";
import { MASK, useMasked } from "@/lib/mask";
import { formatPrice } from "@/lib/money";

/** How long after the last keystroke text is saved. */
export const TYPING_PAUSE = 1000;

type Props = { trade: TradeDetail; changes: Changes };

function NumberInput({ trade, changes, field }: Props & { field: NumberField }) {
  const queue = useSaveQueue();
  const id = useId();
  const { value, source, unsaved } = numberOf(trade, changes, field);
  // The text while it is being edited; null when showing the value.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = FIELD_LABELS[field];
  const masked = useMasked();
  // Editing would show the number, so a hidden amount is read only.
  const hidden = masked && isMoney(field);

  const commit = () => {
    if (draft === null) return;
    const outcome = numberChange(field, draft, value, source === "manual");
    // Keeps what was typed on screen, to be corrected.
    if (outcome.error) return setError(outcome.error);
    if (outcome.change !== undefined) {
      queue.edit(targetOf(trade), { [field]: outcome.change });
    }
    setDraft(null);
    setError(null);
  };

  // Leaving by the Back button removes the input without blurring it.
  const leave = useRef(commit);
  leave.current = commit;
  useEffect(() => () => leave.current(), []);

  const fromRatio =
    field === "take_profit" && trade.take_profit === null && trade.take_profit_from_rr;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex h-6 items-center gap-2">
        <Label htmlFor={id}>{label}</Label>
        {source && <span className="text-muted-foreground text-xs">{SOURCE_LABELS[source]}</span>}
        {source === "manual" && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Reset ${label} to automatic`}
            title="Reset to automatic"
            onClick={() => {
              setDraft(null);
              setError(null);
              queue.edit(targetOf(trade), { [field]: null });
            }}
          >
            <RotateCcw aria-hidden />
          </Button>
        )}
      </div>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        className="tabular-nums"
        aria-invalid={error !== null}
        aria-describedby={error ? `${id}-error` : undefined}
        placeholder={unsaved && value === null ? "Recalculating…" : "—"}
        readOnly={hidden}
        value={
          hidden
            ? value === null
              ? ""
              : MASK
            : (draft ?? (value === null ? "" : NUMBER_FIELDS[field].format(value, trade)))
        }
        onFocus={() => {
          if (!hidden) setDraft((current) => current ?? value ?? "");
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          // The first Escape undoes the typing; the next one closes the drawer.
          if (event.key === "Escape" && draft !== null && draft !== (value ?? "")) {
            event.stopPropagation();
            setDraft(value ?? "");
            setError(null);
          }
        }}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="text-destructive text-xs">
          {error}. Not saved.
        </p>
      )}
      {fromRatio && (
        <p className="text-muted-foreground text-xs">
          From expected RR: {formatPrice(fromRatio, trade.price_decimals)}
        </p>
      )}
    </div>
  );
}

function OutcomeSelect({ trade, changes }: Props) {
  const queue = useSaveQueue();
  const forced =
    "force_breakeven" in changes ? Boolean(changes.force_breakeven) : trade.force_breakeven;
  // While forced, what it would be otherwise isn't known.
  const automatic =
    !trade.force_breakeven && trade.outcome
      ? `Automatic: ${OUTCOMES[trade.outcome].label}`
      : "Automatic";
  const items = [
    { value: "auto", label: automatic },
    { value: "breakeven", label: "Break-even" },
  ];
  return (
    <div className="flex flex-col gap-1">
      <div className="flex h-6 items-center gap-2">
        <span className="font-medium text-sm">Outcome</span>
        {forced && <span className="text-muted-foreground text-xs">Manual</span>}
      </div>
      <Select
        items={items}
        value={forced ? "breakeven" : "auto"}
        onValueChange={(value) =>
          queue.edit(targetOf(trade), { force_breakeven: value === "breakeven" ? true : null })
        }
      >
        <SelectTrigger aria-label="Outcome" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {items.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const textOf = (trade: TradeDetail, changes: Changes, field: TextField) =>
  (field in changes ? changes[field] : trade[field]) ?? "";

function Strategy({ trade, changes }: Props) {
  const queue = useSaveQueue();
  const id = useId();
  // Kept while focused: the server trims the text, which would eat a space just typed.
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? textOf(trade, changes, "strategy");
  const save = (strategy: string, delay = 0) =>
    queue.edit(targetOf(trade), { strategy }, { delay });

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>Strategy</Label>
      <StrategyInput
        id={id}
        value={value}
        onChange={(next) => {
          setDraft(next);
          save(next, TYPING_PAUSE);
        }}
        onPick={(next) => save(next)}
        onFocus={() => setDraft(textOf(trade, changes, "strategy"))}
        onBlur={() => {
          setDraft(null);
          queue.flush(trade.id);
        }}
      />
    </div>
  );
}

function LongText({
  trade,
  changes,
  field,
}: Props & { field: Exclude<TextField, "strategy"> }): ReactNode {
  const queue = useSaveQueue();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{FIELD_LABELS[field]}</Label>
      <Textarea
        id={id}
        maxLength={10_000}
        value={textOf(trade, changes, field)}
        onChange={(event) =>
          queue.edit(targetOf(trade), { [field]: event.target.value }, { delay: TYPING_PAUSE })
        }
        onBlur={() => queue.flush(trade.id)}
      />
    </div>
  );
}

function Notes({ trade, changes, autoFocus }: Props & { autoFocus: boolean }) {
  const queue = useSaveQueue();
  const queryClient = useQueryClient();
  const value = ("notes_md" in changes ? changes.notes_md : trade.journal.notes_md) ?? "";

  // The drawer may have closed since, so this reads the newest notes rather than these props.
  const append = (url: string) => {
    const entry = queue.get(trade.id);
    const stored = queryClient.getQueryData<TradeDetail>(
      readTradeQueryKey({ path: { trade_id: trade.id } }),
    );
    const current = latest(stored ?? trade, entry);
    const unsaved = unsavedOf(entry);
    const notes = ("notes_md" in unsaved ? unsaved.notes_md : current.journal.notes_md) ?? "";
    const image = `![screenshot](${url})`;
    queue.edit(targetOf(current), { notes_md: notes ? `${notes}\n${image}\n` : `${image}\n` });
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-sm">Notes</span>
      <NotesEditor
        tradeId={trade.id}
        value={value}
        autoFocus={autoFocus}
        onChange={(notes_md) => queue.edit(targetOf(trade), { notes_md }, { delay: TYPING_PAUSE })}
        onBlur={() => queue.flush(trade.id)}
        onDetachedUpload={append}
      />
    </div>
  );
}

/** Everything about a trade that you can change. */
export function JournalFields({ trade, changes, focusNotes }: Props & { focusNotes: boolean }) {
  const closed = trade.status === "closed";
  const fields = (Object.keys(NUMBER_FIELDS) as NumberField[]).filter(
    (field) => closed || !NUMBER_FIELDS[field].closedOnly,
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-3 items-start gap-3">
        {fields.map((field) => (
          <NumberInput key={field} trade={trade} changes={changes} field={field} />
        ))}
        {closed && <OutcomeSelect trade={trade} changes={changes} />}
      </div>
      <Strategy trade={trade} changes={changes} />
      <LongText trade={trade} changes={changes} field="went_well" />
      <LongText trade={trade} changes={changes} field="mistakes" />
      <Notes trade={trade} changes={changes} autoFocus={focusNotes} />
    </div>
  );
}
