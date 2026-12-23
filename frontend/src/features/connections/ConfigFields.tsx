import { type Control, Controller } from "react-hook-form";
import type { ConfigField } from "@/client/types.gen";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ConfigValues } from "@/features/connections/schema";

type FormWithConfig = { config: ConfigValues };

/** One input per setting the exchange declares, so a new exchange needs no screen (C-5). */
export function ConfigFields<Values extends FormWithConfig>({
  fields,
  control,
  problems = {},
}: {
  fields: ConfigField[];
  control: Control<Values>;
  /** Messages for inputs, by setting name, shown when the form has none of its own. */
  problems?: Record<string, string>;
}) {
  // The inputs only touch `config`, which every Values has.
  const configControl = control as unknown as Control<FormWithConfig>;

  return fields.map(({ name, label, type, required, description }) => (
    <Controller
      key={name}
      control={configControl}
      name={`config.${name}`}
      render={({ field: { value, ref, ...field }, fieldState }) => {
        const id = `config-${name}`;
        const error =
          fieldState.error ?? (problems[name] ? { message: problems[name] } : undefined);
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
              spellCheck={false}
              required={required}
              aria-invalid={!!error}
              {...field}
              value={typeof value === "string" ? value : ""}
            />
            {description && <FieldDescription>{description}</FieldDescription>}
            <FieldError errors={[error]} />
          </Field>
        );
      }}
    />
  ));
}
