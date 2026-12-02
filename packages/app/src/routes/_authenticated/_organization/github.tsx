import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_organization/github")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/settings/organization/integrations",
      search: location.search,
      replace: true,
    });
  },
});
