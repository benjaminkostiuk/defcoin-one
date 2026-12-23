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

/** A private key's shape: 32 bytes of hex, with or without 0x. No exchange setting is one. */
const KEY_SHAPE = /^(0x)?[0-9a-fA-F]{64}$/;

export const looksLikeKey = (value: string) => KEY_SHAPE.test(value.trim());

export const KEY_MESSAGE = "That looks like a private key. Never paste one here. It was cleared.";

/** Why a typed value cannot be right, found without asking the server. Empty is not a problem. */
export function localProblems(fields: ConfigField[], values: ConfigValues): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const { name, label, type, pattern } of fields) {
    const value = values[name];
    if (type !== "string" || typeof value !== "string" || value.trim() === "") continue;
    if (looksLikeKey(value)) problems[name] = KEY_MESSAGE;
    else if (pattern && !new RegExp(pattern).test(value.trim())) {
      problems[name] = `${label} isn't in the right format.`;
    }
  }
  return problems;
}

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
      for (const [name, message] of Object.entries(localProblems(fields, config))) {
        context.addIssue({ code: "custom", path: ["config", name], message });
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
