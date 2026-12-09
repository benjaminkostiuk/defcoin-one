import { type Control, Controller } from "react-hook-form";
import type { ConfigField } from "@/client/types.gen";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ConfigValues } from "@/features/connections/schema";

type FormWithConfig = { config: ConfigValues };

/** One input per setting the exchange declares, so a new exchange needs no screen (C-5). */
export function ConfigFields<Values extends FormWithConfig>({
  fields,
  control,
}: {
  fields: ConfigField[];
  control: Control<Values>;
}) {
  // The inputs only touch `config`, which every Values has.
  const configControl = control as unknown as Control<FormWithConfig>;

  return fields.map(({ name, label, type, required }) => (
    <Controller
      key={name}
      control={configControl}
      name={`config.${name}`}
      render={({ field: { value, ref, ...field }, fieldState: { error } }) => {
        const id = `config-${name}`;
        return type === "boolean" ? (
          <Field orientation="horizontal" data-invalid={!!error}>
            <Checkbox
              id={id}
              inputRef={ref}
              checked={value === true}
              onCheckedChange={field.onChange}
            />
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <FieldError errors={[error]} />
          </Field>
        ) : (
          <Field data-invalid={!!error}>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <Input
              id={id}
              ref={ref}
              autoComplete="off"
              required={required}
              aria-invalid={!!error}
              {...field}
              value={typeof value === "string" ? value : ""}
            />
            <FieldError errors={[error]} />
          </Field>
        );
      }}
    />
  ));
}
