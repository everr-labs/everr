import { createFileRoute } from "@tanstack/react-router";
import { adoptHandlers } from "#app/routes/api/cli/resources/-adopt.server.ts";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";

export const Route = createFileRoute("/api/cli/orgs/$orgId/resources/$kind/$project/$slug/adopt")({
  server: {
    handlers: {
      POST: withCliOrganization(adoptHandlers.POST),
    },
  },
});
