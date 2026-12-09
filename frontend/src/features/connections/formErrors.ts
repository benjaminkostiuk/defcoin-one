import { ApiError } from "@/lib/api";

export const isGone = (error: unknown) =>
  error instanceof ApiError && error.code === "connection_not_found";

/** The message for a whole request that failed. `action` completes "Couldn't …". */
export function requestErrorMessage(error: unknown, action: string): string {
  if (error instanceof ApiError) {
    if (error.status === null || error.status >= 500) return "Can't reach the server. Try again.";
    if (error.code === "origin_not_allowed") return "This address isn't allowed to make changes.";
  }
  return `Couldn't ${action}. Try again.`;
}

/** The server's messages for the inputs the form has, as [input name, message]. */
export function fieldErrors<Name extends string>(
  error: unknown,
  names: readonly Name[],
): [Name, string][] {
  const fields = error instanceof ApiError ? (error.fields ?? {}) : {};
  return names.filter((name) => name in fields).map((name) => [name, fields[name]]);
}
