import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, isUnauthenticated } from "@/lib/api";

declare module "@tanstack/react-query" {
  interface Register {
    // `handlesAuth`: the mutation deals with an "unauthenticated" answer itself.
    mutationMeta: { handlesAuth?: boolean };
  }
}

// A 4xx answer will not change by asking again.
function shouldRetry(failureCount: number, error: unknown): boolean {
  const status = error instanceof ApiError ? error.status : null;
  if (status !== null && status < 500) return false;
  return failureCount < 1;
}

export function createQueryClient(onUnauthenticated: () => void): QueryClient {
  const handle = (error: unknown) => {
    if (isUnauthenticated(error)) onUnauthenticated();
  };
  return new QueryClient({
    queryCache: new QueryCache({ onError: handle }),
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        if (!mutation.meta?.handlesAuth) handle(error);
      },
    }),
    defaultOptions: { queries: { retry: shouldRetry } },
  });
}
