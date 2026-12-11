import { createFileRoute } from "@tanstack/react-router";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";
import { meHandlers } from "#app/routes/api/cli/-me.server.ts";

export const Route = createFileRoute("/api/cli/me")({
  server: {
    handlers: {
      GET: withCliOrganization(meHandlers.GET),
    },
  },
});
