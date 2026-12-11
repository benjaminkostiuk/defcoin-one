import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { logoutMutation } from "@/client/@tanstack/react-query.gen";
import { isUnauthenticated } from "@/lib/api";

export function useLogout(onLoggedOut: () => void) {
  const queryClient = useQueryClient();
  const router = useRouter();

  const leave = () => {
    onLoggedOut();
    queryClient.clear();
    return router.navigate({ to: "/login" });
  };

  return useMutation({
    ...logoutMutation(),
    meta: { handlesAuth: true },
    onSuccess: leave,
    // Already logged out is as good as done. Anything else leaves the session in place.
    onError: (error) => (isUnauthenticated(error) ? leave() : undefined),
  });
}
