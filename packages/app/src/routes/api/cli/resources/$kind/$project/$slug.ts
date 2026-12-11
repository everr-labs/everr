import { createFileRoute } from "@tanstack/react-router";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";
import { resourceHandlers } from "#app/routes/api/cli/resources/-resource.server.ts";

export const Route = createFileRoute("/api/cli/resources/$kind/$project/$slug")({
  server: {
    handlers: {
      GET: withCliOrganization(resourceHandlers.GET),
      DELETE: withCliOrganization(resourceHandlers.DELETE),
    },
  },
});
