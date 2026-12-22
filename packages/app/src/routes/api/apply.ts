import { createFileRoute } from "@tanstack/react-router";
import { withApplyAuth } from "#app/data/as-code/apply-auth.server.ts";
import { postApply } from "./-apply.server";

export const Route = createFileRoute("/api/apply")({
  server: {
    handlers: {
      POST: withApplyAuth(postApply),
    },
  },
});
