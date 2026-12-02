import { layouts } from "@composition/layouts";
import { AppShell, ShellNavLink } from "@everr/telemetry-explorer/shell";
import { SidebarMenu } from "@everr/ui/components/sidebar";
import { useQuery } from "@tanstack/react-query";
import { Outlet, useMatches, useRouteContext } from "@tanstack/react-router";
import { Settings } from "lucide-react";
import { homeView } from "#app/common/onboarding.ts";
import { CommandBar } from "#app/components/command-bar.tsx";
import { PreviewIndicator } from "#app/components/preview-indicator.tsx";
import { settingsAccent } from "#app/components/settings-layout.tsx";
import { homeStatusQueryOptions } from "#app/data/onboarding/options.ts";
import { TimeAnchorProvider } from "#app/hooks/time-anchor.tsx";
import { navGroups } from "#app/lib/navigation.ts";

export function DashboardLayout() {
  const { session } = useRouteContext({ from: "/_authenticated" });

  // Structurally shared: the router updates matches at every navigation step,
  // and re-rendering the whole shell on each was most of a navigation's cost.
  const matches = useMatches({
    select: (all) =>
      all.map((match) => ({
        routeId: match.routeId,
        setupRequested: "setup" in match.search && match.search.setup === 1,
      })),
    structuralSharing: true,
  });
  const homeMatch = matches.find(
    (match) =>
      match.routeId === "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_padded/",
  );
  const homeStatus = useQuery({
    ...homeStatusQueryOptions(session.user.id, session.session.activeOrganizationId ?? ""),
    enabled: Boolean(homeMatch && session.session.activeOrganizationId),
    // Home owns the poll; the layout only observes its cached view decision.
    refetchInterval: false,
  });
  // The account pages share this shell but not the organization's time range.
  const hasTimeRange = matches.some(
    (match) => match.routeId === "/_authenticated/_organization/_dashboard",
  );
  // Home decides for itself; every other page leaves it to its routes.
  let hideTimeRangePicker: boolean | undefined;
  if (homeMatch) {
    hideTimeRangePicker = homeView(homeStatus.data, homeMatch.setupRequested) !== "dashboard";
  }

  if (!session.session.activeOrganizationId) {
    return <Outlet />;
  }

  return (
    <AppShell
      nav={navGroups}
      sidebarFooter={
        <>
          <SidebarMenu className={settingsAccent}>
            <ShellNavLink to="/settings" title="Settings" icon={Settings} />
          </SidebarMenu>
          <layouts.UserMenu />
        </>
      }
      dataActions={
        <>
          <PreviewIndicator />
          <CommandBar />
        </>
      }
      hideTimeRangePicker={hideTimeRangePicker}
    >
      {hasTimeRange ? (
        <TimeAnchorProvider>
          <Outlet />
        </TimeAnchorProvider>
      ) : (
        <Outlet />
      )}
    </AppShell>
  );
}
