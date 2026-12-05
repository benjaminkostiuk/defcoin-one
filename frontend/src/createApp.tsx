import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type RouterHistory, RouterProvider } from "@tanstack/react-router";
import { hasSession } from "@/features/auth/session";
import { createQueryClient } from "@/lib/query";
import { createAppRouter } from "@/router";
import "@/lib/api";

/** One app instance. Tests pass a memory history. */
export function createApp(history?: RouterHistory) {
  const queryClient: QueryClient = createQueryClient(() => {
    // Only a session that ends mid-use; the route guard handles never having had one.
    if (!hasSession(queryClient)) return;
    const redirect = router.state.location.href;
    queryClient.clear();
    void router.navigate({ to: "/login", search: { redirect } });
  });
  const router = createAppRouter(queryClient, history);

  const element = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return { element, queryClient, router };
}
