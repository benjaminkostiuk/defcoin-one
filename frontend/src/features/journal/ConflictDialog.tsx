import type { TradeDetail } from "@/client/types.gen";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FIELD_LABELS, isMoney } from "@/features/journal/fields";
import { useEntry, useSaveQueue } from "@/features/journal/JournalProvider";
import type { Changes, Field } from "@/features/journal/saveQueue";
import { MASK, useMasked } from "@/lib/mask";

function describe(field: Field, value: Changes[Field], masked: boolean): string {
  if (field === "force_breakeven") return value ? "Break-even" : "Automatic";
  if (field === "merged_journals_reviewed") return value ? "Reviewed" : "Not reviewed";
  if (value === null || value === undefined || value === "") return "(empty)";
  return masked && isMoney(field) ? MASK : String(value);
}

function stored(trade: TradeDetail, field: Field, masked: boolean): string {
  if (field === "merged_journals_reviewed") {
    return describe(field, !trade.review_flags.includes("merged_journals"), masked);
  }
  const value = trade.journal[field];
  // A number with no override of its own is the automatic one.
  if (value === null && !["strategy", "mistakes", "went_well", "notes_md"].includes(field)) {
    return "Automatic";
  }
  return describe(field, value, masked);
}

/** The trade changed elsewhere while you were editing it: choose which version to keep. */
export function ConflictDialog({ tradeId }: { tradeId: string }) {
  const queue = useSaveQueue();
  const masked = useMasked();
  const entry = useEntry(tradeId);
  const server = entry?.status === "conflict" ? entry.server : null;

  return (
    <AlertDialog open={server !== null}>
      <AlertDialogContent className="max-h-[85vh] overflow-y-auto data-[size=default]:sm:max-w-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>This trade was changed elsewhere</AlertDialogTitle>
          <AlertDialogDescription>
            Another tab or an import saved it while you were editing. Choose which to keep.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {server &&
          (Object.entries(entry?.pending ?? {}) as [Field, Changes[Field]][]).map(
            ([field, mine]) => (
              <div key={field} className="grid grid-cols-2 gap-3 text-sm">
                <h3 className="col-span-2 font-semibold">{FIELD_LABELS[field]}</h3>
                {[
                  ["Yours", describe(field, mine, masked)],
                  ["Saved", stored(server, field, masked)],
                ].map(([title, text]) => (
                  <div key={title} className="flex min-w-0 flex-col gap-1">
                    <span className="text-muted-foreground text-xs">{title}</span>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border p-2 font-sans">
                      {text}
                    </pre>
                  </div>
                ))}
              </div>
            ),
          )}
        <AlertDialogFooter>
          <Button variant="outline" onClick={() => queue.resolve(tradeId, "saved")}>
            Use saved
          </Button>
          <Button onClick={() => queue.resolve(tradeId, "mine")}>Keep mine</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
