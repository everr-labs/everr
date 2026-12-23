import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@everr/ui/components/empty";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { z } from "zod";
import {
  NotOrganizationAdminError,
  requireOrganizationAdmin,
} from "#app/data/organization-admin.ts";
import { requireOrganization, requireOrganizationSetupDone } from "#app/lib/route-access.ts";

export const Route = createFileRoute("/_authenticated/settings/organization")({
  validateSearch: z.object({
    github_install: z.string().optional(),
    reason: z.string().optional(),
  }),
  staticData: { breadcrumb: "Organization" },
  // The one check for every Organization page: an organization, and an admin.
  beforeLoad: async (options) => {
    const { entryRedirect, ...organization } = await requireOrganization({
      ...options,
      search: {},
    });
    requireOrganizationSetupDone(entryRedirect, options);
    const promoted = await requireOrganizationAdmin({
      context: { ...options.context, ...organization },
    });
    return { ...organization, ...promoted };
  },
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

// Shows the outcome of a GitHub App install, which returns here.
function OrganizationSettingsLayout() {
  const { github_install: githubInstall, reason } = Route.useSearch();
  return (
    <>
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
          {reason === "installation_not_accessible"
            ? "The GitHub App is installed, but not linked to this organization: your GitHub account can't access any repository in the installation. Sign in to GitHub with an account that can, then try again."
            : `Failed to link GitHub installation${reason ? ` (${reason})` : ""}.`}
        </p>
      )}
      <Outlet />
    </>
  );
}
