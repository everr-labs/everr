import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/cli/capabilities")({
  server: {
    handlers: {
      GET: () =>
        Response.json(
          { organizationSelection: true },
          { headers: { "Cache-Control": "no-store" } },
        ),
    },
  },
});
