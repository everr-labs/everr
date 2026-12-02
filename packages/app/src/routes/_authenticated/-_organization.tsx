import { createFileRoute } from "@tanstack/react-router";
import { requireOrganization, requireOrganizationSetupDone } from "#app/lib/route-access.ts";

export const Route = createFileRoute("/_authenticated/_organization")({
  beforeLoad: async (options) => {
    const { entryRedirect, ...context } = await requireOrganization(options);
    requireOrganizationSetupDone(entryRedirect, options);
    return { ...context, organizationEntryBlocked: Boolean(entryRedirect) };
  },
});
