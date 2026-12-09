import type { ComponentProps } from "react";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function NicknameField({
  error,
  ...input
}: ComponentProps<typeof Input> & { error?: { message?: string } }) {
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor="nickname">Nickname</FieldLabel>
      <Input id="nickname" autoComplete="off" aria-invalid={!!error} {...input} />
      <FieldError errors={[error]} />
    </Field>
  );
}
