import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { readTradeOptions, readTradeQueryKey } from "@/client/@tanstack/react-query.gen";
import { updateJournal } from "@/client/sdk.gen";
import type { JournalUpdate, TradeDetail, TradeList } from "@/client/types.gen";
import { toasts } from "@/components/ui/toast";
import { type Entry, type SaveApi, SaveQueue } from "@/features/journal/saveQueue";

const Context = createContext<SaveQueue | null>(null);

// Everything a journal save can change on screen.
const AFFECTED = ["listTrades", "readTradeSummary", "listStrategies", "readCalendar"];

function apiFor(queryClient: QueryClient): SaveApi {
  return {
    // Run as a mutation, so a lost login is handled like everywhere else.
    save: (id, body) =>
      queryClient
        .getMutationCache()
        .build<TradeDetail, Error, JournalUpdate, unknown>(queryClient, {
          mutationFn: async (changes) => {
            const { data } = await updateJournal({
              path: { trade_id: id },
              body: changes,
              throwOnError: true,
            });
            return data;
          },
        })
        .execute(body),
    load: (id) =>
      queryClient.fetchQuery({ ...readTradeOptions({ path: { trade_id: id } }), staleTime: 0 }),
    saved: (trade) => {
      toasts.close(`failed-${trade.id}`);
      toasts.close(`conflict-${trade.id}`);
      queryClient.setQueryData(readTradeQueryKey({ path: { trade_id: trade.id } }), trade);
      // Shown at once; the refetch below settles order, filters and totals.
      queryClient.setQueriesData<TradeList>(
        { queryKey: [{ _id: "listTrades" }] },
        (list) =>
          list && {
            ...list,
            items: list.items.map((row) =>
              row.id === trade.id ? { ...row, ...trade, notes_preview: row.notes_preview } : row,
            ),
          },
      );
      for (const _id of AFFECTED) void queryClient.invalidateQueries({ queryKey: [{ _id }] });
    },
  };
}

/** One save queue for the whole app, so the table and the drawer can't overwrite each other. */
export function JournalProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [queue] = useState(() => {
    const open = (id: string) =>
      void router.navigate({
        to: "/trades",
        search: (previous) => ({ ...previous, view: undefined, trade: id }),
      });
    const problem = (id: string, title: string, action: string, onClick: () => void) =>
      toasts.add({
        id,
        title,
        type: "error",
        priority: "high",
        timeout: 0,
        actionProps: { children: action, onClick },
      });
    const queue: SaveQueue = new SaveQueue(apiFor(queryClient), {
      saved: (entry: Entry, what) =>
        toasts.add({
          id: `saved-${entry.id}`,
          title: `Saved: ${entry.name} ${what.map(lower).join(", ")}`,
        }),
      failed: (entry) => {
        const id = `failed-${entry.id}`;
        const title = `Couldn't save ${entry.name}: ${entry.error}`;
        const refused = entry.errorStatus !== null && entry.errorStatus < 500;
        if (refused) problem(id, title, "Open", () => open(entry.id));
        else problem(id, title, "Retry", () => queue.retry(entry.id));
      },
      conflict: (entry) =>
        problem(`conflict-${entry.id}`, `${entry.name} was changed elsewhere`, "Review", () =>
          open(entry.id),
        ),
    });
    return queue;
  });

  useEffect(() => {
    queue.resume();
    const online = () => queue.retry();
    const leaving = (event: BeforeUnloadEvent) => {
      if (queue.hasUnsaved()) event.preventDefault();
    };
    window.addEventListener("online", online);
    window.addEventListener("beforeunload", leaving);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("beforeunload", leaving);
      queue.dispose();
    };
  }, [queue]);

  return <Context value={queue}>{children}</Context>;
}

// "Stop loss" reads as "stop loss" mid-sentence; "PnL %" and "R" keep their capitals.
const lower = (label: string) =>
  label.replace(/^[A-Z](?=[a-z]+( |$))/, (letter) => letter.toLowerCase());

export function useSaveQueue(): SaveQueue {
  const queue = useContext(Context);
  if (!queue) throw new Error("useSaveQueue needs a JournalProvider");
  return queue;
}

/** What is unsaved or just saved for one trade. */
export function useEntry(id: string): Entry | undefined {
  const queue = useSaveQueue();
  return useSyncExternalStore(queue.subscribe, () => queue.get(id));
}
