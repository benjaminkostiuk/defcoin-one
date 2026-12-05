import type { QueryClient } from "@tanstack/react-query";
import { readSessionOptions, readSessionQueryKey } from "@/client/@tanstack/react-query.gen";
import type { SessionResponse } from "@/client/types.gen";
import { isUnauthenticated } from "@/lib/api";

export const sessionOptions = () => ({ ...readSessionOptions(), retry: false });

export const hasSession = (queryClient: QueryClient) =>
  queryClient.getQueryData(readSessionQueryKey()) !== undefined;

/** The current session, or null when logged out. Throws when the server can't say. */
export async function loadSession(queryClient: QueryClient): Promise<SessionResponse | null> {
  try {
    return await queryClient.ensureQueryData(sessionOptions());
  } catch (error) {
    if (isUnauthenticated(error)) return null;
    throw error;
  }
}
