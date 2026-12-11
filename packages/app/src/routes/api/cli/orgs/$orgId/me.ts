import { createFileRoute } from "@tanstack/react-router";
import { meHandlers } from "#app/routes/api/cli/-me.server.ts";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";

export const Route = createFileRoute("/api/cli/orgs/$orgId/me")({
  server: {
    handlers: {
      GET: withCliOrganization(meHandlers.GET),
    },
  },
});
