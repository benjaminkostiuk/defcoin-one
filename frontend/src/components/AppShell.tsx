import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { ArrowLeftRight, LogOut, Plug } from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/toast";
import { useLogout } from "@/features/auth/useLogout";
import { JournalProvider, useSaveQueue } from "@/features/journal/JournalProvider";
import { ServerBanner, ServerStatus } from "@/features/status/ServerStatus";

const PAGES = [
  { to: "/trades", label: "Trades", Icon: ArrowLeftRight },
  { to: "/connections", label: "Connections", Icon: Plug },
] as const;

export function AppShell() {
  return (
    <JournalProvider>
      <Shell />
      <Toaster />
    </JournalProvider>
  );
}

function Shell() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const queue = useSaveQueue();
  const logout = useLogout(() => queue.clear());
  const [confirming, setConfirming] = useState(false);

  return (
    <SidebarProvider>
      <Sidebar collapsible="none" className="sticky top-0 h-svh border-r">
        <SidebarHeader className="px-4 py-3 font-semibold">DefCoin One</SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <nav aria-label="Main">
              <SidebarMenu>
                {PAGES.map(({ to, label, Icon }) => (
                  <SidebarMenuItem key={to}>
                    <SidebarMenuButton isActive={pathname.startsWith(to)} render={<Link to={to} />}>
                      <Icon aria-hidden />
                      <span>{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </nav>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <ServerStatus />
          {logout.isError && (
            <p role="alert" className="px-2 text-destructive text-xs">
              Couldn't log out. You're still logged in.
            </p>
          )}
          <Button
            variant="ghost"
            disabled={logout.isPending}
            onClick={() => (queue.hasUnsaved() ? setConfirming(true) : logout.mutate({}))}
          >
            <LogOut aria-hidden />
            Log out
          </Button>
        </SidebarFooter>
      </Sidebar>
      {/* `min-w-0`: a wide table scrolls inside the page instead of stretching it. */}
      <SidebarInset className="min-w-0 p-6">
        <ServerBanner />
        <Outlet />
      </SidebarInset>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Log out with unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Some journal changes haven't reached the server. Logging out discards them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirming(false);
                logout.mutate({});
              }}
            >
              Log out anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarProvider>
  );
}
