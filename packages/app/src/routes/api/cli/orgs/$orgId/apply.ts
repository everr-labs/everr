import { createFileRoute } from "@tanstack/react-router";
import { postApply } from "#app/routes/api/-apply.server.ts";
import {
  applyAuthErrorResponse,
  buildApplyContext,
  resolveApplyAuth,
} from "#app/data/as-code/apply-auth.server.ts";

export const Route = createFileRoute("/api/cli/orgs/$orgId/apply")({
  server: {
    handlers: {
      POST: async ({ request, params: { orgId } }) => {
        let apiAuth: Awaited<ReturnType<typeof resolveApplyAuth>>;
        try {
          apiAuth = await resolveApplyAuth(request.headers, orgId);
        } catch (error) {
          const response = applyAuthErrorResponse(error);
          if (response) return response;
          throw error;
        }
        return postApply({ request, context: buildApplyContext(apiAuth) });
      },
    },
  },
});
