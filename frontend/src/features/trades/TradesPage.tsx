import { getRouteApi, useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CalendarView } from "@/features/calendar/CalendarView";
import { usePreferences } from "@/features/trades/preferences";
import type { TradesSearch } from "@/features/trades/search";
import { TradeList } from "@/features/trades/TradeList";

// Loaded when a trade is first opened, since the notes editor is large.
const TradeDrawer = lazy(() =>
  import("@/features/journal/TradeDrawer").then((module) => ({ default: module.TradeDrawer })),
);

const route = getRouteApi("/app/trades");

export function TradesPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const router = useRouter();
  const [preferences, setPreferences] = usePreferences();
  // Everything about the view lives in the address, so Back and reload restore it.
  const change = useCallback(
    (patch: Partial<TradesSearch>, options?: { replace: boolean }) => {
      void navigate({ search: (previous) => ({ ...previous, ...patch }), ...options });
    },
    [navigate],
  );

  // The drawer stays mounted after closing, so it can slide away.
  const [shown, setShown] = useState(search.trade);
  if (search.trade && search.trade !== shown) setShown(search.trade);
  const [focusNotes, setFocusNotes] = useState(false);
  // Whether closing can simply go back to the list that opened the drawer.
  const openedHere = useRef(false);
  useEffect(() => {
    if (!search.trade) openedHere.current = false;
  }, [search.trade]);

  const open = useCallback(
    (trade: string, notes = false) => {
      setFocusNotes(notes);
      openedHere.current = true;
      change({ trade });
    },
    [change],
  );
  const close = () => {
    if (!openedHere.current) return change({ trade: undefined }, { replace: true });
    openedHere.current = false;
    router.history.back();
  };

  return (
    <>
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
          <TradeList
            search={search}
            onChange={change}
            onOpen={open}
            preferences={preferences}
            onPreferences={setPreferences}
          />
        </TabsContent>
        <TabsContent value="calendar">
          <CalendarView
            search={search}
            onChange={change}
            onOpen={open}
            preferences={preferences}
            onPreferences={setPreferences}
          />
        </TabsContent>
      </Tabs>
      {shown && (
        <Suspense fallback={null}>
          <TradeDrawer
            key={shown}
            tradeId={shown}
            open={search.trade === shown}
            focusNotes={focusNotes}
            dateStyle={preferences.dateStyle}
            onClose={close}
          />
        </Suspense>
      )}
    </>
  );
}
