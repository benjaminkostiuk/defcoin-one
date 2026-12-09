import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import {
  createConnectionMutation,
  listConnectionsQueryKey,
} from "@/client/@tanstack/react-query.gen";
import type { ExchangeResponse } from "@/client/types.gen";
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
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfigFields } from "@/features/connections/ConfigFields";
import { fieldErrors, requestErrorMessage } from "@/features/connections/formErrors";
import { NicknameField } from "@/features/connections/NicknameField";
import { configToSend, connectionSchema, defaultConfig } from "@/features/connections/schema";

/** Mounted only while open, so every opening starts empty. */
export function AddConnectionDialog({
  exchanges,
  onClose,
}: {
  exchanges: ExchangeResponse[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const only = exchanges.length === 1 ? exchanges[0] : undefined;
  const form = useForm({
    resolver: zodResolver(connectionSchema(exchanges)),
    defaultValues: {
      exchange: only?.key ?? "",
      nickname: "",
      config: defaultConfig(only?.config_fields ?? []),
    },
  });
  const { errors } = form.formState;
  const selected = useWatch({ control: form.control, name: "exchange" });
  const configFields = exchanges.find(({ key }) => key === selected)?.config_fields ?? [];

  const create = useMutation({
    ...createConnectionMutation(),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: listConnectionsQueryKey() });
      onClose();
    },
    onError: (error) => {
      const inputs = [
        "exchange" as const,
        "nickname" as const,
        ...configFields.map(({ name }) => `config.${name}` as const),
      ];
      const found = fieldErrors(error, inputs);
      for (const [name, message] of found) form.setError(name, { message });
      if (found.length === 0) setFailure(requestErrorMessage(error, "add the connection"));
    },
  });

  const submit = form.handleSubmit(({ exchange, nickname, config }) => {
    setFailure(null);
    create.mutate({
      body: { exchange, nickname, config: configToSend(configFields, config) },
    });
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !create.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add connection</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <FieldGroup>
            {failure && (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            )}
            <Controller
              control={form.control}
              name="exchange"
              render={({ field }) => (
                <Field data-invalid={!!errors.exchange}>
                  <FieldLabel htmlFor="exchange">Exchange</FieldLabel>
                  <Select
                    items={exchanges.map(({ key, name }) => ({ value: key, label: name }))}
                    value={field.value || null}
                    onValueChange={(value) => {
                      const next = exchanges.find(({ key }) => key === value);
                      field.onChange(next?.key ?? "");
                      form.setValue("config", defaultConfig(next?.config_fields ?? []));
                    }}
                  >
                    <SelectTrigger
                      id="exchange"
                      ref={field.ref}
                      className="w-full"
                      aria-invalid={!!errors.exchange}
                    >
                      <SelectValue placeholder="Choose an exchange" />
                    </SelectTrigger>
                    <SelectContent>
                      {exchanges.map(({ key, name }) => (
                        <SelectItem key={key} value={key}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldError errors={[errors.exchange]} />
                </Field>
              )}
            />
            <NicknameField autoFocus error={errors.nickname} {...form.register("nickname")} />
            <ConfigFields fields={configFields} control={form.control} />
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />} disabled={create.isPending}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Adding…" : "Add"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
