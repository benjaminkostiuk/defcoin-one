import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { ArrowLeftRight, LogOut, Plug } from "lucide-react";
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
import { useLogout } from "@/features/auth/useLogout";
import { ServerBanner, ServerStatus } from "@/features/status/ServerStatus";

const PAGES = [
  { to: "/trades", label: "Trades", Icon: ArrowLeftRight },
  { to: "/connections", label: "Connections", Icon: Plug },
] as const;

export function AppShell() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const logout = useLogout();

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
          <Button variant="ghost" disabled={logout.isPending} onClick={() => logout.mutate({})}>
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
    </SidebarProvider>
  );
}
