import type { ConfigField, ExchangeResponse } from "@/client/types.gen";
import { z } from "@/lib/zod";

export type ConfigValues = Record<string, string | boolean>;

// The same rules as the backend's Nickname.
export const nicknameSchema = z
  .string()
  .trim()
  .min(1, "Enter a nickname.")
  // Counted in characters, as the backend does, not in UTF-16 units.
  .refine((value) => [...value].length <= 64, "Use 64 characters or fewer.")
  .regex(/^\P{Cc}*$/u, "Remove the control characters.");

export function connectionSchema(exchanges: ExchangeResponse[]) {
  return z
    .object({
      exchange: z.string().min(1, "Choose an exchange."),
      nickname: nicknameSchema,
      config: z.record(z.string(), z.union([z.string(), z.boolean()])),
    })
    .superRefine(({ exchange, config }, context) => {
      const fields = exchanges.find(({ key }) => key === exchange)?.config_fields ?? [];
      for (const { name, label, type, required } of fields) {
        if (type === "string" && required && !config[name]) {
          context.addIssue({
            code: "custom",
            path: ["config", name],
            message: `${label} is required.`,
          });
        }
      }
    });
}

export function defaultConfig(fields: ConfigField[]): ConfigValues {
  return Object.fromEntries(
    fields.map((field) => [field.name, field.default ?? (field.type === "boolean" ? false : "")]),
  );
}

/** What to send. An optional text left empty is left out, so the backend's default applies. */
export function configToSend(fields: ConfigField[], values: ConfigValues): ConfigValues {
  return Object.fromEntries(
    fields
      .filter(({ name, required }) => required || values[name] !== "")
      .map(({ name }) => [name, values[name]]),
  );
}
