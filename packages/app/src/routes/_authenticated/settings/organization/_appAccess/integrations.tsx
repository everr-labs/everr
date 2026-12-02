import { createFileRoute, notFound } from "@tanstack/react-router";
import { GithubPage, githubInstallStatusOptions } from "#app/integrations/github/page.tsx";

export const Route = createFileRoute(
  "/_authenticated/settings/organization/_appAccess/integrations",
)({
  staticData: { breadcrumb: "Third-party integrations" },
  beforeLoad: ({ context: { githubEnabled } }) => {
    if (!githubEnabled) throw notFound();
  },
  loader: async ({ context: { queryClient } }) => {
    await queryClient.prefetchQuery(githubInstallStatusOptions);
  },
  head: () => ({ meta: [{ title: "Everr - GitHub" }] }),
  component: GithubPage,
});
