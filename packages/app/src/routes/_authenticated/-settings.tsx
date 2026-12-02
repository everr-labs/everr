import { settings } from "@composition/settings";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, isRedirect } from "@tanstack/react-router";
import { SettingsLayout } from "#app/components/settings-layout.tsx";
import { refreshOrganizationAccess } from "#app/data/organization-admin.ts";
import { expectOrganization } from "#app/lib/expected-organization.ts";
import { isOrganizationAdmin } from "#app/lib/organization-role.ts";
import { appAccessQuery, readAppAccess } from "#app/lib/require-app-access.ts";
import { ensureRouteAccess } from "#app/lib/route-access-cache.ts";
import { organizationAccessQuery } from "#app/lib/route-access.ts";

const accountOnly = {
  organizationAccess: undefined,
  organizationSettingsHome: undefined,
  appSettings: false,
};

export const Route = createFileRoute("/_authenticated/settings")({
  staticData: { breadcrumb: "Settings" },
  beforeLoad: async ({ context: { session, queryClient }, location, cause }) => {
    if (!session.session.activeOrganizationId) return accountOnly;
    try {
      const options = organizationAccessQuery(session);
      const cached = queryClient.getQueryData(options.queryKey);
      const access = await ensureRouteAccess(queryClient, options, location.href);
      if (access.status !== "available") return accountOnly;

      // Recheck cached roles on entry and before picking a default page.
      const pathname = location.pathname.replace(/\/$/, "");
      const pickingDefault = pathname === "/settings" || pathname === "/settings/organization";
      const current =
        cached && (cause === "enter" || pickingDefault || !isOrganizationAdmin(access.memberRole))
          ? await refreshOrganizationAccess(queryClient, session)
          : access;
      if (current?.status !== "available" || !isOrganizationAdmin(current.memberRole))
        return accountOnly;

      // The policy read follows the session's active organization. Name the
      // one this page shows first, so a switch in another tab is refused
      // instead of caching that organization's policy under this one's key.
      expectOrganization({ organizationId: current.organization.id, userId: session.user.id });
      const appSettings =
        !current.entryRedirect &&
        settings.isAppSettingsAvailable(
          current.organization,
          await readAppAccess(queryClient, current.organization.id, location.href),
        );
      return {
        organizationAccess: current,
        appSettings,
        organizationSettingsHome: appSettings
          ? ("/settings/organization/general" as const)
          : settings.billingPath,
      };
    } catch (error) {
      if (isRedirect(error)) throw error;
      // Account settings only need a session.
      return accountOnly;
    }
  },
  component: SettingsRouteLayout,
});

function SettingsRouteLayout() {
  const { organizationAccess, appSettings } = Route.useRouteContext();
  return organizationAccess ? (
    <AdminSettingsLayout
      organization={organizationAccess.organization}
      entryBlocked={Boolean(organizationAccess.entryRedirect)}
      initialAppSettings={appSettings}
    />
  ) : (
    <SettingsLayout />
  );
}

function AdminSettingsLayout({
  organization,
  entryBlocked,
  initialAppSettings,
}: {
  organization: { id: string; metadata: unknown };
  entryBlocked: boolean;
  initialAppSettings: boolean;
}) {
  const { data: policy } = useQuery({
    ...appAccessQuery(organization.id),
    // Let Billing explicitly invalidate the live sidebar policy.
    staleTime: Infinity,
    enabled: !entryBlocked,
  });
  const appSettings =
    !entryBlocked &&
    (policy ? settings.isAppSettingsAvailable(organization, policy) : initialAppSettings);
  return <SettingsLayout organization={{ appSettings }} />;
}
