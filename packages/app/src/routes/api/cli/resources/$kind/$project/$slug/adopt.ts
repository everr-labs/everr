import { createFileRoute } from "@tanstack/react-router";
import { withCliOrganization } from "#app/lib/cli-organization.server.ts";
import { adoptHandlers } from "#app/routes/api/cli/resources/-adopt.server.ts";

export const Route = createFileRoute("/api/cli/resources/$kind/$project/$slug/adopt")({
  server: {
    handlers: {
      POST: withCliOrganization(adoptHandlers.POST),
    },
  },
});
