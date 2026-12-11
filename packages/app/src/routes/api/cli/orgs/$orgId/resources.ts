import { createFileRoute } from "@tanstack/react-router";
import { resourcesHandlers } from "#app/routes/api/cli/resources/-list.server.ts";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";

export const Route = createFileRoute("/api/cli/orgs/$orgId/resources")({
  server: {
    handlers: {
      GET: withCliOrganization(resourcesHandlers.GET),
    },
  },
});
