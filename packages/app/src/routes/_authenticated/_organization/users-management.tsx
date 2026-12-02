import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_organization/users-management")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/organization/members", replace: true });
  },
});
