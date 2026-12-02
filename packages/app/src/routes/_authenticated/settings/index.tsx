import { createFileRoute, redirect } from "@tanstack/react-router";
import { isOrganizationAdmin } from "#app/lib/organization-role.ts";

export const Route = createFileRoute("/_authenticated/settings/")({
  beforeLoad: ({ context: { organizationAccess } }) => {
    throw redirect({
      to: isOrganizationAdmin(organizationAccess?.memberRole)
        ? "/settings/organization"
        : "/settings/account/profile",
      replace: true,
    });
  },
});
