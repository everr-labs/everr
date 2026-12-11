import { createFileRoute } from "@tanstack/react-router";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";
import { resourcesHandlers } from "#app/routes/api/cli/resources/-list.server.ts";

export const Route = createFileRoute("/api/cli/resources")({
  server: {
    handlers: {
      GET: withCliOrganization(resourcesHandlers.GET),
    },
  },
});
