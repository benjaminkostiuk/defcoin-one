export const HOME = "/portfolio";

/** Where to go after login: `target` if it is a page of this app, else the home page. */
export function safeRedirect(target: unknown): string {
  if (typeof target !== "string" || !target.startsWith("/")) return HOME;
  // Resolve it as the browser would: backslashes, tabs and newlines can turn a path into
  // another site's address.
  const url = new URL(target, window.location.origin);
  if (url.origin !== window.location.origin) return HOME;
  if (url.pathname.startsWith("//") || url.pathname === "/login") return HOME;
  return url.pathname + url.search + url.hash;
}
