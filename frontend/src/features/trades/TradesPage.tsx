import { getRouteApi } from "@tanstack/react-router";
import { useCallback } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { TradesSearch } from "@/features/trades/search";
import { TradeList } from "@/features/trades/TradeList";

const route = getRouteApi("/app/trades");

export function TradesPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  // Everything about the view lives in the address, so Back and reload restore it.
  const change = useCallback(
    (patch: Partial<TradesSearch>, options?: { replace: boolean }) => {
      void navigate({ search: (previous) => ({ ...previous, ...patch }), ...options });
    },
    [navigate],
  );

  return (
    <Tabs
      value={search.view ?? "list"}
      onValueChange={(view) => change({ view: view === "calendar" ? view : undefined })}
      className="gap-4"
    >
      {/* Equal outer columns keep the view switch in the middle of the page. */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4">
        <h1 className="font-semibold text-3xl">Trades</h1>
        {/* Larger than the usual tabs, as the page's main switch. */}
        <TabsList aria-label="View" className="group-data-horizontal/tabs:h-11">
          <TabsTrigger value="list" className="px-5 text-lg">
            List
          </TabsTrigger>
          <TabsTrigger value="calendar" className="px-5 text-lg">
            Calendar
          </TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="list">
        <TradeList search={search} onChange={change} />
      </TabsContent>
      <TabsContent value="calendar">
        <p className="text-muted-foreground">The calendar view isn't built yet.</p>
      </TabsContent>
    </Tabs>
  );
}
