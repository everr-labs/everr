import { createFileRoute } from "@tanstack/react-router";
import { segmentsHandlers } from "#app/routes/api/cli/recordings/-segments.server.ts";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";

export const Route = createFileRoute("/api/cli/orgs/$orgId/recordings/segments")({
  server: {
    handlers: {
      GET: withCliOrganization(segmentsHandlers.GET),
    },
  },
});
