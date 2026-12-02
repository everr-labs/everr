import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_organization/github")({
  beforeLoad: ({ location }) => {
    throw redirect({ to: "/settings/integrations", search: location.search, replace: true });
  },
});
