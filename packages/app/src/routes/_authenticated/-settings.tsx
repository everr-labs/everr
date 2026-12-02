import { settings } from "@composition/settings";
import { createFileRoute } from "@tanstack/react-router";
import { SettingsLayout } from "#app/components/settings-layout.tsx";
import { isOrganizationAdmin } from "#app/lib/organization-role.ts";
import { ensureRouteAccess } from "#app/lib/route-access-cache.ts";
import { organizationAccessQuery } from "#app/lib/route-access.ts";

export const Route = createFileRoute("/_authenticated/settings")({
  staticData: { breadcrumb: "Settings" },
  // Never refuses: Account needs no organization. The Organization pages
  // guard themselves; this only decides what the sidebar offers.
  beforeLoad: async ({ context: { session, queryClient }, location }) => {
    if (!session.session.activeOrganizationId) return { organizationAccess: undefined };
    const access = await ensureRouteAccess(
      queryClient,
      organizationAccessQuery(session),
      location.href,
    );
    if (access.status !== "available") return { organizationAccess: undefined };
    if (isOrganizationAdmin(access.memberRole))
      await settings.loadAppSettingsAvailability?.(queryClient, access.organization);
    return { organizationAccess: access };
  },
  component: SettingsRouteLayout,
});

function SettingsRouteLayout() {
  const { organizationAccess } = Route.useRouteContext();
  return organizationAccess && isOrganizationAdmin(organizationAccess.memberRole) ? (
    <AdminSettingsLayout
      organization={organizationAccess.organization}
      entryBlocked={Boolean(organizationAccess.entryRedirect)}
    />
  ) : (
    <SettingsLayout />
  );
}

function AdminSettingsLayout({
  organization,
  entryBlocked,
}: {
  organization: { id: string; metadata: unknown };
  entryBlocked: boolean;
}) {
  const appSettings = settings.useAppSettingsAvailable(organization) && !entryBlocked;
  return <SettingsLayout organization={{ appSettings }} />;
}
