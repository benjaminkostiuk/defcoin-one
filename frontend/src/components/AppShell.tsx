import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowLeftRight, ChartLine, Eye, EyeOff, LogOut, Plug } from "lucide-react";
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
import { MaskContext, useMasked, useStoredMask } from "@/lib/mask";

const PAGES = [
  { to: "/portfolio", label: "Portfolio", Icon: ChartLine },
  { to: "/trades", label: "Trades", Icon: ArrowLeftRight },
  { to: "/connections", label: "Connections", Icon: Plug },
] as const;

// The selected page is solid black, so it stands apart from the grey of a hover.
const SELECTED =
  "data-active:bg-primary data-active:text-primary-foreground data-active:hover:bg-primary data-active:hover:text-primary-foreground data-active:active:bg-primary data-active:active:text-primary-foreground";

export function AppShell() {
  const [masked, toggleMask] = useStoredMask();
  return (
    // Around everything, so the drawer and pop-ups hide their amounts too.
    <MaskContext value={masked}>
      <JournalProvider>
        <Shell onToggleMask={toggleMask} />
        <Toaster />
      </JournalProvider>
    </MaskContext>
  );
}

function Shell({ onToggleMask }: { onToggleMask: () => void }) {
  const masked = useMasked();
  const MaskIcon = masked ? Eye : EyeOff;
  const pathname = useLocation({ select: (location) => location.pathname });
  const queue = useSaveQueue();
  const logout = useLogout(() => queue.clear());
  const [confirming, setConfirming] = useState(false);

  return (
    <SidebarProvider>
      <Sidebar collapsible="none" className="sticky top-0 h-svh border-r">
        <SidebarHeader className="flex-row items-center gap-2 px-4 py-3 font-semibold text-base">
          <img src="/favicon.svg" alt="" className="size-6" />
          Defcoin One
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <nav aria-label="Main">
              <SidebarMenu>
                {PAGES.map(({ to, label, Icon }) => (
                  <SidebarMenuItem key={to}>
                    <SidebarMenuButton
                      // Tall, since there are only a couple of pages to fill the space.
                      size="lg"
                      className={cn("px-3", SELECTED)}
                      isActive={pathname.startsWith(to)}
                      render={<Link to={to} />}
                    >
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
          {logout.isError && (
            <p role="alert" className="px-2 text-destructive text-xs">
              Couldn't log out. You're still logged in.
            </p>
          )}
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton onClick={onToggleMask}>
                <MaskIcon aria-hidden />
                <span>{masked ? "Unmask" : "Mask"}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                disabled={logout.isPending}
                onClick={() => (queue.hasUnsaved() ? setConfirming(true) : logout.mutate({}))}
              >
                <LogOut aria-hidden />
                <span>Log out</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <ServerStatus />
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
