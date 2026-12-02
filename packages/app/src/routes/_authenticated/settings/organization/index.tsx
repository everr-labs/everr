import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/settings/organization/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/organization/general", replace: true });
  },
});
