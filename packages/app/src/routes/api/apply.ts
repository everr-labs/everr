import { createFileRoute } from "@tanstack/react-router";
import { requireOrgOrApiKeyMiddleware } from "#app/data/as-code/apply-auth.server.ts";
import { postApply } from "./-apply.server";

export const Route = createFileRoute("/api/apply")({
  server: {
    middleware: [requireOrgOrApiKeyMiddleware],
    handlers: {
      POST: postApply,
    },
  },
});
