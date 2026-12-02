import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_organization/_dashboard/_padded/billing")({
  staticData: { allowDuringOrganizationSetup: true },
  beforeLoad: () => {
    throw redirect({ to: "/settings/billing", replace: true });
  },
});
