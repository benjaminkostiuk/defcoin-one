import { ApiError, isUnauthenticated } from "@/lib/api";

export function loginErrorMessage(error: unknown): string {
  // Login succeeded, yet the very next request had no session.
  if (isUnauthenticated(error)) return "Your browser didn't keep the session cookie.";
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  if (error.code === "wrong_password") return "Wrong password.";
  if (error.status === 429) {
    const minutes = error.retryAfter ? Math.ceil(error.retryAfter / 60) : null;
    const wait = minutes ? `in ${minutes} ${minutes === 1 ? "minute" : "minutes"}` : "later";
    return `Too many failed tries. Try again ${wait}.`;
  }
  if (error.status === 403) return "This address isn't allowed to log in.";
  if (error.status === null || error.status >= 500) return "Can't reach the server. Try again.";
  return "Something went wrong. Try again.";
}
