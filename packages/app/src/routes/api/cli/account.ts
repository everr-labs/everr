import { createFileRoute } from "@tanstack/react-router";
import { getCliAccount } from "#app/lib/cli-organization.server.ts";
import { AuthError, authErrorResponse } from "#app/lib/org-session.server.ts";

export const Route = createFileRoute("/api/cli/account")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          return Response.json(await getCliAccount(request.headers), {
            headers: { "cache-control": "no-store" },
          });
        } catch (error) {
          if (error instanceof AuthError) return authErrorResponse(error);
          throw error;
        }
      },
    },
  },
});
