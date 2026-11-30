import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@everr/ui/components/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@everr/ui/components/sidebar";
import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { Link, useRouteContext } from "@tanstack/react-router";
import {
  ChevronsUpDown,
  CookieIcon,
  GitPullRequest,
  KeyRound,
  LogOut,
  Settings,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { authClient } from "#app/lib/auth-client.ts";
import { clearFilterOptionsCache } from "#app/lib/filter-options-cache.ts";
import { isOrganizationAdmin } from "#app/lib/organization-role.ts";
import { useOpenConsentSettings } from "#app/telemetry/consent-gate.tsx";

export interface UserMenuProps {
  organizationSwitcher?: ReactNode;
  /** Rendered inside the organization group, only for organization admins. */
  organizationItems?: ReactNode;
}

export function UserMenu({ organizationSwitcher, organizationItems }: UserMenuProps) {
  const openConsentSettings = useOpenConsentSettings();
  const { data: session } = authClient.useSession();
  const { data: activeOrg } = authClient.useActiveOrganization();
  const userRole = activeOrg?.members?.find((m) => m.userId === session?.user?.id)?.role;
  const { githubEnabled } = useRouteContext({ from: "__root__" });
  const isAdmin = isOrganizationAdmin(userRole);
  const { isMobile } = useSidebar();

  if (!session?.user) {
    return null;
  }

  const { user } = session;
  const nameParts = (user.name ?? "").split(" ");
  const firstName = nameParts[0] ?? "";
  const lastName = nameParts.slice(1).join(" ");
  const fullName = user.name ?? user.email;

  const initials = (firstName.slice(0, 1) + lastName.slice(0, 1)).toUpperCase() || "?";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
              />
            }
          >
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground text-xs font-medium">
              {user.image ? (
                <img
                  src={user.image}
                  alt={fullName}
                  className="size-full object-cover rounded-sm"
                />
              ) : (
                initials
              )}
            </div>
            <div className="grid flex-1 text-left text-sm leading-tight transition-opacity duration-200 ease-sidebar motion-reduce:transition-none group-data-[collapsible=icon]:opacity-0">
              <span className="overflow-hidden whitespace-nowrap font-medium">{fullName}</span>
              <span className="overflow-hidden whitespace-nowrap text-xs">
                {activeOrg?.name ?? " "}
              </span>
            </div>
            <ChevronsUpDown className="ml-auto size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--anchor-width) min-w-56 rounded-lg"
            side={isMobile ? "top" : "right"}
            align="end"
            sideOffset={4}
          >
            <div className="flex items-center gap-2 px-2 py-1.5 text-left text-sm">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground text-xs font-medium">
                {initials}
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{fullName}</span>
                <span className="truncate text-xs">{activeOrg?.name ?? " "}</span>
              </div>
            </div>
            {organizationSwitcher ? (
              <>
                <DropdownMenuSeparator />
                {organizationSwitcher}
              </>
            ) : null}
            {activeOrg && isAdmin ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Organization settings</DropdownMenuLabel>
                  <DropdownMenuItem render={<Link to="/users-management" />} nativeButton={false}>
                    <Users />
                    Members
                  </DropdownMenuItem>
                  <DropdownMenuItem render={<Link to="/api-keys" />} nativeButton={false}>
                    <KeyRound />
                    API keys
                  </DropdownMenuItem>
                  {githubEnabled ? (
                    <DropdownMenuItem render={<Link to="/github" />} nativeButton={false}>
                      <GitPullRequest />
                      GitHub
                    </DropdownMenuItem>
                  ) : null}
                  {organizationItems}
                </DropdownMenuGroup>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Account &amp; privacy</DropdownMenuLabel>
              <DropdownMenuItem render={<Link to="/account" />} nativeButton={false}>
                <Settings />
                Account settings
              </DropdownMenuItem>
              <DropdownMenuItem onClick={openConsentSettings}>
                <CookieIcon />
                Privacy preferences
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() =>
                void authClient.signOut({
                  fetchOptions: {
                    onSuccess: () => {
                      clearFilterOptionsCache();
                      clearPersistentLocalCache();
                      window.location.href = "/";
                    },
                  },
                })
              }
            >
              <LogOut />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
