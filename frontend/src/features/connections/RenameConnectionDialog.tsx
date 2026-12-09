import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import {
  listConnectionsQueryKey,
  updateConnectionMutation,
} from "@/client/@tanstack/react-query.gen";
import type { ConnectionResponse } from "@/client/types.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { fieldErrors, isGone, requestErrorMessage } from "@/features/connections/formErrors";
import { NicknameField } from "@/features/connections/NicknameField";
import { nicknameSchema } from "@/features/connections/schema";
import { z } from "@/lib/zod";

const schema = z.object({ nickname: nicknameSchema });

export function RenameConnectionDialog({
  connection,
  onClose,
}: {
  connection: ConnectionResponse;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { nickname: connection.nickname },
  });

  const reloadAndClose = async () => {
    await queryClient.invalidateQueries({ queryKey: listConnectionsQueryKey() });
    onClose();
  };

  const rename = useMutation({
    ...updateConnectionMutation(),
    onSuccess: reloadAndClose,
    onError: (error) => {
      // Deleted somewhere else: there is nothing left to rename.
      if (isGone(error)) return reloadAndClose();
      const found = fieldErrors(error, ["nickname"]);
      for (const [name, message] of found) form.setError(name, { message });
      if (found.length === 0) setFailure(requestErrorMessage(error, "rename the connection"));
    },
  });

  const submit = form.handleSubmit(({ nickname }) => {
    setFailure(null);
    if (nickname === connection.nickname) return onClose();
    rename.mutate({ path: { connection_id: connection.id }, body: { nickname } });
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !rename.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename connection</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <FieldGroup>
            {failure && (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            )}
            <NicknameField
              autoFocus
              error={form.formState.errors.nickname}
              {...form.register("nickname")}
            />
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />} disabled={rename.isPending}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={rename.isPending}>
              {rename.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
