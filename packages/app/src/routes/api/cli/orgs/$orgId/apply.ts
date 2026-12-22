import { createFileRoute } from "@tanstack/react-router";
import { postApply } from "#app/routes/api/-apply.server.ts";
import { withApplyAuth } from "#app/data/as-code/apply-auth.server.ts";

export const Route = createFileRoute("/api/cli/orgs/$orgId/apply")({
  server: {
    handlers: {
      POST: withApplyAuth(postApply),
    },
  },
});
