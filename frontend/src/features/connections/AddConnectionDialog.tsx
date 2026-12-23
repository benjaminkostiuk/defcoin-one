import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleX } from "lucide-react";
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
import { type CheckStatus, useConfigCheck } from "@/features/connections/useConfigCheck";
import { cn } from "@/lib/utils";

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
  const chosen = exchanges.find(({ key }) => key === selected);
  const configFields = chosen?.config_fields ?? [];
  const config = useWatch({ control: form.control, name: "config" });
  const check = useConfigCheck({
    exchange: chosen,
    config,
    clear: (name) => form.setValue(`config.${name}`, ""),
  });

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
    // Nothing is created until the latest settings have passed the exchange's check.
    if (!check.passed) return;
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
            <ConfigFields fields={configFields} control={form.control} problems={check.messages} />
            <CheckLine
              status={check.status}
              exchange={chosen?.name ?? ""}
              rejection={check.rejection}
              onRetry={check.retry}
            />
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />} disabled={create.isPending}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={create.isPending || !check.passed}>
              {create.isPending ? "Adding…" : "Add"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function checkText(status: CheckStatus, exchange: string, rejection: string | undefined) {
  switch (status) {
    case "checking":
      return `Checking with ${exchange}…`;
    case "passed":
      return "Connection Successful";
    case "rejected":
      return rejection ?? `${exchange} didn't accept these settings.`;
    case "unreachable":
      return `Couldn't check with ${exchange}. Nothing can be added until it does.`;
    default:
      return null;
  }
}

/** The result of the check: a tick or a cross with words, so colour is never the only cue. */
function CheckLine({
  status,
  exchange,
  rejection,
  onRetry,
}: {
  status: CheckStatus;
  exchange: string;
  rejection: string | undefined;
  onRetry: () => void;
}) {
  const text = checkText(status, exchange, rejection);
  if (!text) return null;
  const failed = status === "rejected" || status === "unreachable";
  return (
    <p
      role={failed ? "alert" : "status"}
      className={cn(
        "flex items-center gap-2 text-sm",
        status === "passed" && "font-medium text-win",
        failed && "font-medium text-destructive",
        !failed && status !== "passed" && "text-muted-foreground",
      )}
    >
      {status === "passed" && <CircleCheck aria-hidden className="size-4 shrink-0" />}
      {failed && <CircleX aria-hidden className="size-4 shrink-0" />}
      {text}
      {status === "unreachable" && (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </p>
  );
}
