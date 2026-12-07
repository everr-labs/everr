import { createFileRoute } from "@tanstack/react-router";
import { handleNewsletterSubscribe, readNewsletterConfig } from "@/lib/newsletter";

export const Route = createFileRoute("/api/newsletter")({
  server: {
    handlers: {
      POST: async ({ request }) => handleNewsletterSubscribe(request, readNewsletterConfig()),
    },
  },
});
