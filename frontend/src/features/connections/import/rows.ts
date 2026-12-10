import type { NormalizedFill, ParsedItem, ParseResponse } from "@/client/types.gen";

export type RowStatus = ParsedItem["status"];

export type ImportFile = { id: number; file: File } & (
  | { state: "reading" }
  | { state: "failed"; message: string; canRetry: boolean }
  | { state: "read"; result: ParseResponse }
);

export type Row = {
  key: string;
  fileName: string;
  line: number;
  status: RowStatus;
  /** What importing the row sends. Rows without one can't be ticked. */
  fill: NormalizedFill | null;
  message: string | null;
};

/** The ticks you changed, by row key. Other rows keep their default. */
export type Choices = ReadonlyMap<string, boolean>;

export const STATUS_LABELS: Record<RowStatus, string> = {
  new: "New",
  changed: "Changed",
  duplicate: "Duplicate",
  skipped: "Skipped",
  invalid: "Invalid",
};

export const CONFLICT_MESSAGE =
  "Another file has different values for this ID. Remove one of the files.";

// "1.500" and "1.5" are the same amount.
const trimZeros = (value: string | null) =>
  value?.includes(".") ? value.replace(/\.?0+$/, "") : value;

// The same values the server compares to decide whether two fills differ.
const comparedValues = (fill: NormalizedFill) =>
  JSON.stringify([
    fill.instrument.native_key,
    fill.side,
    fill.kind,
    trimZeros(fill.quantity),
    trimZeros(fill.price),
    trimZeros(fill.fee),
    trimZeros(fill.liquidation_trigger_price),
    fill.executed_at,
  ]);

/**
 * One list from every file that was read, in order. The server only compares rows within a file,
 * so repeats and disagreements between files are settled here (I-9).
 */
export function mergeRows(files: readonly ImportFile[]): Row[] {
  const read = files.flatMap((file) => (file.state === "read" ? [file] : []));

  const versions = new Map<string, Set<string>>();
  for (const { result } of read) {
    for (const { fill } of result.items) {
      if (!fill) continue;
      const seen = versions.get(fill.external_id) ?? new Set<string>();
      versions.set(fill.external_id, seen.add(comparedValues(fill)));
    }
  }

  const listed = new Set<string>();
  return read.flatMap(({ id, file, result }) =>
    result.items.map((item): Row => {
      const row = { ...item, key: `${id}:${item.line}`, fileName: file.name };
      if (!item.fill) return row;
      const { external_id } = item.fill;
      if ((versions.get(external_id)?.size ?? 0) > 1) {
        return { ...row, status: "invalid", fill: null, message: CONFLICT_MESSAGE };
      }
      if (listed.has(external_id)) return { ...row, status: "duplicate" };
      listed.add(external_id);
      return row;
    }),
  );
}

/** Only new fills start ticked, so nothing stored changes unless you ask. */
export const isTicked = (row: Row, choices: Choices) =>
  row.fill !== null && (choices.get(row.key) ?? row.status === "new");
