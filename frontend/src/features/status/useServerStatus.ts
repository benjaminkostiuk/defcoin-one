import { useQuery } from "@tanstack/react-query";
import { readStatusOptions } from "@/client/@tanstack/react-query.gen";

export type ServerState = "checking" | "ok" | "database_down" | "unreachable";

const LABELS: Record<ServerState, string> = {
  checking: "Checking server…",
  ok: "Server and database OK",
  database_down: "Database unavailable",
  unreachable: "Can't reach the server or database",
};

export function useServerStatus(): { state: ServerState; label: string } {
  const { data, isError } = useQuery({ ...readStatusOptions(), refetchInterval: 60_000 });
  // An error wins over data left from an earlier check.
  const state = isError
    ? "unreachable"
    : !data
      ? "checking"
      : data.database.status === "ok"
        ? "ok"
        : "database_down";
  return { state, label: LABELS[state] };
}
