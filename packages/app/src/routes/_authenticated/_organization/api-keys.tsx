import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_organization/api-keys")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/organization/api-keys", replace: true });
  },
});
