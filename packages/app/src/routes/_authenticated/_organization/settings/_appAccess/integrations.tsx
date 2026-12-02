import { createFileRoute, notFound } from "@tanstack/react-router";
import {
  GithubPage,
  githubInstallStatusOptions,
  githubReposOptions,
} from "#app/integrations/github/page.tsx";

export const Route = createFileRoute(
  "/_authenticated/_organization/settings/_appAccess/integrations",
)({
  staticData: { breadcrumb: "Third-party integrations" },
  beforeLoad: ({ context: { githubEnabled } }) => {
    if (!githubEnabled) throw notFound();
  },
  loader: async ({ context: { queryClient } }) => {
    await queryClient.prefetchQuery(githubInstallStatusOptions);
    // Not awaited: the list comes from GitHub's API, and the page should not wait on it.
    const installations = queryClient.getQueryData(githubInstallStatusOptions.queryKey);
    if (installations?.some((installation) => installation.installed)) {
      void queryClient.prefetchQuery(githubReposOptions);
    }
  },
  head: () => ({ meta: [{ title: "Everr - GitHub" }] }),
  component: GithubPage,
});
