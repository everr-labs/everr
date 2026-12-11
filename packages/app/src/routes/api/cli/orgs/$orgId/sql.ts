import { createFileRoute } from "@tanstack/react-router";
import { sqlHandlers } from "#app/routes/api/cli/-sql.server.ts";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";

export const Route = createFileRoute("/api/cli/orgs/$orgId/sql")({
  server: {
    handlers: {
      POST: withCliOrganization(sqlHandlers.POST),
    },
  },
});
