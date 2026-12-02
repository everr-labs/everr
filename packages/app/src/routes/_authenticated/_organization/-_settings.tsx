import { layouts } from "@composition/layouts";
import { settings } from "@composition/settings";
import { AppShell } from "@everr/telemetry-explorer/shell";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@everr/ui/components/empty";
import { ScrollingPageContainer } from "@everr/ui/components/page-layout";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ArrowLeft, CreditCard, GitPullRequest, KeyRound, Settings, Users } from "lucide-react";
import { z } from "zod";
import {
  NotOrganizationAdminError,
  requireOrganizationAdmin,
} from "#app/data/organization-admin.ts";
import type { NavGroup } from "#app/lib/navigation.ts";

export const Route = createFileRoute("/_authenticated/_organization/settings")({
  validateSearch: z.object({
    github_install: z.string().optional(),
    reason: z.string().optional(),
  }),
  staticData: { breadcrumb: "Settings" },
  beforeLoad: requireOrganizationAdmin,
  errorComponent: ({ error }) => {
    if (
      error instanceof NotOrganizationAdminError ||
      (error instanceof Error && error.message === "Not authorized")
    ) {
      return (
        <Empty className="min-h-full">
          <EmptyHeader>
            <EmptyTitle as="h2">Not authorized</EmptyTitle>
            <EmptyDescription>You don&apos;t have permission to view this page.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      );
    }
    throw error;
  },
  component: OrganizationSettingsLayout,
});

function OrganizationSettingsLayout() {
  const { organization, githubEnabled, organizationEntryBlocked } = Route.useRouteContext();
  const { github_install: githubInstall, reason } = Route.useSearch();
  const appSettingsReady = settings.useAppSettingsAvailable(organization);
  const appSettingsAvailable = appSettingsReady && !organizationEntryBlocked;

  const sections: NavGroup["items"] = [];
  if (appSettingsAvailable)
    sections.push({ title: "General", url: "/settings/general", icon: Settings });
  if (settings.billingPath) {
    sections.push({ title: "Billing", url: settings.billingPath, icon: CreditCard });
  }
  if (appSettingsAvailable) {
    sections.push(
      { title: "Members", url: "/settings/members", icon: Users },
      { title: "API keys", url: "/settings/api-keys", icon: KeyRound },
    );
    if (githubEnabled) {
      sections.push({
        title: "Third-party integrations",
        url: "/settings/integrations",
        icon: GitPullRequest,
      });
    }
  }

  return (
    <AppShell
      sidebarNavLabel="Organization settings"
      sidebarFooter={<layouts.UserMenu />}
      nav={[
        {
          accent: "[--nav-accent:var(--ctp-lavender)]",
          items: [{ title: "Back to app", url: "/", icon: ArrowLeft, exact: true }],
        },
        { label: "Settings", accent: "[--nav-accent:var(--ctp-lavender)]", items: sections },
      ]}
    >
      <ScrollingPageContainer>
        {githubInstall === "linked" && (
          <p className="mx-auto mb-4 w-full max-w-4xl rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success">
            GitHub installation linked successfully.
          </p>
        )}
        {githubInstall === "error" && (
          <p
            role="alert"
            className="mx-auto mb-4 w-full max-w-4xl rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            Failed to link GitHub installation{reason ? ` (${reason})` : ""}.
          </p>
        )}
        <Outlet />
      </ScrollingPageContainer>
    </AppShell>
  );
}
