import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  deleteConnectionMutation,
  listConnectionsQueryKey,
} from "@/client/@tanstack/react-query.gen";
import type { ConnectionResponse } from "@/client/types.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { isGone, requestErrorMessage } from "@/features/connections/formErrors";

/** Asks first (C-4). Mounted only while open, so the erase box always starts unticked. */
export function DeleteConnectionDialog({
  connection,
  onClose,
}: {
  connection: ConnectionResponse;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [erase, setErase] = useState(false);

  const reloadAndClose = async () => {
    await queryClient.invalidateQueries({ queryKey: listConnectionsQueryKey() });
    onClose();
  };

  const remove = useMutation({
    ...deleteConnectionMutation(),
    onSuccess: reloadAndClose,
    // Already deleted is as good as done.
    onError: (error) => (isGone(error) ? reloadAndClose() : undefined),
  });

  return (
    <AlertDialog open onOpenChange={(open) => !open && !remove.isPending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">Delete "{connection.nickname}"?</AlertDialogTitle>
          <AlertDialogDescription>
            {erase
              ? "Its trades, fills and journal notes are erased. This can't be undone."
              : "Its trades are kept. A new connection can't take them over, so importing the same files again would create duplicates."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && !isGone(remove.error) && (
          <Alert variant="destructive">
            <AlertDescription>
              {requestErrorMessage(remove.error, "delete the connection")}
            </AlertDescription>
          </Alert>
        )}
        <Field orientation="horizontal">
          <Checkbox
            id="erase-trades"
            checked={erase}
            disabled={remove.isPending}
            onCheckedChange={setErase}
          />
          <FieldLabel htmlFor="erase-trades">
            Also erase its trades, fills and journal notes
          </FieldLabel>
        </Field>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate({
                path: { connection_id: connection.id },
                query: { erase_trades: erase },
              })
            }
          >
            {remove.isPending ? "Deleting…" : erase ? "Delete and erase" : "Delete connection"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
