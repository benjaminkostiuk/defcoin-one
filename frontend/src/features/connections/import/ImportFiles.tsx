import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import {
  importFillsMutation,
  listConnectionsQueryKey,
  parseCsvMutation,
} from "@/client/@tanstack/react-query.gen";
import type { ImportResponse } from "@/client/types.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { isGone, requestErrorMessage } from "@/features/connections/formErrors";
import { FileDrop } from "@/features/connections/import/FileDrop";
import { ReviewTable } from "@/features/connections/import/ReviewTable";
import {
  type Choices,
  type ImportFile,
  isTicked,
  mergeRows,
} from "@/features/connections/import/rows";
import { ApiError } from "@/lib/api";

// The server's limits.
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILLS = 10_000;

// Problems with the file itself, which trying again won't fix. The server's message says which.
const FILE_PROBLEMS = ["invalid_csv", "file_too_large", "too_many_rows", "request_too_large"];

function readFailure(error: unknown) {
  if (error instanceof ApiError && FILE_PROBLEMS.includes(error.code)) {
    return { state: "failed", message: error.message, canRetry: false } as const;
  }
  const message = requestErrorMessage(error, "read the file");
  return { state: "failed", message, canRetry: true } as const;
}

/** Choose files, tick fills, import. Nothing from a file is kept once you leave. */
export function ImportFiles({ connectionId }: { connectionId: string }) {
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [choices, setChoices] = useState<Choices>(new Map());
  const nextId = useRef(0);
  const parse = useMutation(parseCsvMutation());
  const save = useMutation(importFillsMutation());

  const path = { connection_id: connectionId };
  // If the connection was deleted elsewhere, reloading the list makes the page say so.
  const reloadIfGone = (error: unknown) => {
    if (isGone(error)) void queryClient.invalidateQueries({ queryKey: listConnectionsQueryKey() });
  };

  // Does nothing to a file that was removed while being read.
  const settle = (next: ImportFile) =>
    setFiles((current) => current.map((item) => (item.id === next.id ? next : item)));

  const read = async (id: number, file: File) => {
    if (file.size > MAX_FILE_BYTES) {
      const message = "The file is larger than 5 MB";
      settle({ id, file, state: "failed", message, canRetry: false });
      return;
    }
    settle({ id, file, state: "reading" });
    try {
      const result = await parse.mutateAsync({ path, body: { file } });
      settle({ id, file, state: "read", result });
    } catch (error) {
      reloadIfGone(error);
      settle({ id, file, ...readFailure(error) });
    }
  };

  const add = (chosen: File[]) => {
    const added = chosen.map((file) => ({ id: nextId.current++, file }));
    setFiles((current) => [
      ...current,
      ...added.map((item) => ({ ...item, state: "reading" as const })),
    ]);
    for (const { id, file } of added) void read(id, file);
  };

  const tick = (keys: string[], ticked: boolean) =>
    setChoices((current) => {
      const next = new Map(current);
      for (const key of keys) next.set(key, ticked);
      return next;
    });

  if (save.data) {
    return (
      <Done
        result={save.data}
        onAgain={() => {
          setFiles([]);
          setChoices(new Map());
          save.reset();
        }}
      />
    );
  }

  const rows = mergeRows(files);
  const selected = rows.filter((row) => isTicked(row, choices));
  const fills = selected.flatMap((row) => row.fill ?? []);
  const overwritten = selected.filter((row) => row.status === "changed").length;
  const reading = files.some((file) => file.state === "reading");
  const warnings = new Set(
    files.flatMap((file) => (file.state === "read" ? file.result.warnings : [])),
  );

  return (
    <div className="flex flex-col gap-4">
      <FileDrop compact={files.length > 0} disabled={save.isPending} onFiles={add} />

      {files.length > 0 && (
        <ul aria-label="Chosen files" className="flex flex-col gap-1 text-sm">
          {files.map((item) => (
            <li key={item.id} className="flex items-center gap-3">
              <span className="font-medium">{item.file.name}</span>
              {item.state === "reading" && <span role="status">Reading…</span>}
              {item.state === "read" && (
                <span className="text-muted-foreground">
                  {item.result.items.length} {item.result.items.length === 1 ? "row" : "rows"}
                </span>
              )}
              {item.state === "failed" && (
                <span role="alert" className="flex items-center gap-1 text-destructive">
                  <TriangleAlert aria-hidden className="size-4" />
                  {item.message}
                </span>
              )}
              <span className="ml-auto flex gap-1">
                {item.state === "failed" && item.canRetry && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Retry ${item.file.name}`}
                    disabled={save.isPending}
                    onClick={() => void read(item.id, item.file)}
                  >
                    Retry
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${item.file.name}`}
                  disabled={save.isPending}
                  onClick={() => setFiles((current) => current.filter(({ id }) => id !== item.id))}
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {[...warnings].map((warning) => (
        <Alert key={warning}>
          <TriangleAlert aria-hidden />
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      ))}

      {files.some((file) => file.state === "read") && (
        <>
          <ReviewTable
            rows={rows}
            choices={choices}
            showFileName={files.length > 1}
            disabled={save.isPending}
            onTick={tick}
          />
          <div className="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-3">
            {save.isError && (
              <Alert variant="destructive">
                <AlertDescription>
                  {requestErrorMessage(save.error, "import the fills")}
                </AlertDescription>
              </Alert>
            )}
            <div className="flex items-center justify-between gap-4">
              <p className="text-sm">
                {fills.length} {fills.length === 1 ? "fill" : "fills"} selected
                {overwritten > 0 &&
                  ` · ${overwritten} will overwrite ${overwritten === 1 ? "a stored fill" : "stored fills"}`}
                {fills.length > MAX_FILLS && " · Import at most 10,000 at a time"}
              </p>
              <Button
                disabled={
                  save.isPending || reading || fills.length === 0 || fills.length > MAX_FILLS
                }
                // The fills go back exactly as the server parsed them.
                onClick={() => save.mutate({ path, body: { fills } }, { onError: reloadIfGone })}
              >
                {save.isPending
                  ? "Importing…"
                  : `Import ${fills.length} ${fills.length === 1 ? "fill" : "fills"}`}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Done({ result, onAgain }: { result: ImportResponse; onAgain: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border p-10">
      <CircleCheck aria-hidden className="size-8" />
      <div role="status" className="text-center">
        <p className="font-semibold text-lg">Import complete</p>
        <p className="text-muted-foreground">
          {result.added} added · {result.updated} updated · {result.skipped} already stored
        </p>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" onClick={onAgain}>
          Import more files
        </Button>
        <Link to="/connections" className={buttonVariants()}>
          Back to connections
        </Link>
      </div>
    </div>
  );
}
