import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  type RouterHistory,
  redirect,
} from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { EmptyPage, Loading, ServerUnreachable } from "@/components/views";
import { LoginPage } from "@/features/auth/LoginPage";
import { HOME } from "@/features/auth/safeRedirect";
import { loadSession } from "@/features/auth/session";
import { ConnectionsPage } from "@/features/connections/ConnectionsPage";
import { ImportPage } from "@/features/connections/import/ImportPage";
import { portfolioSearch } from "@/features/portfolio/search";
import { tradesSearch } from "@/features/trades/search";
import { TradesPage } from "@/features/trades/TradesPage";

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === "string" ? { redirect: search.redirect } : {},
  beforeLoad: async ({ context }) => {
    // If the server can't answer, show the form; submitting it will say what is wrong.
    const session = await loadSession(context.queryClient).catch(() => null);
    if (session) throw redirect({ to: HOME });
  },
  component: LoginPage,
});

// Everything under this route needs a session. Add new pages here.
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ context, location }) => {
    if (!(await loadSession(context.queryClient))) {
      throw redirect({ to: "/login", search: { redirect: location.href } });
    }
  },
  component: AppShell,
  errorComponent: ServerUnreachable,
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: HOME });
  },
});

const portfolioRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/portfolio",
  validateSearch: portfolioSearch,
  // Loaded on first visit, since the chart library is large.
  component: lazyRouteComponent(
    () => import("@/features/portfolio/PortfolioPage"),
    "PortfolioPage",
  ),
});

const tradesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/trades",
  validateSearch: tradesSearch,
  component: TradesPage,
});

const connectionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/connections",
  component: ConnectionsPage,
});

const importRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/connections/$connectionId/import",
  component: ImportPage,
});

const notFoundRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "$",
  component: () => <EmptyPage title="Not found" message="There is no page at this address." />,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([
    indexRoute,
    portfolioRoute,
    tradesRoute,
    connectionsRoute,
    importRoute,
    notFoundRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    context: { queryClient },
    defaultPendingComponent: Loading,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
