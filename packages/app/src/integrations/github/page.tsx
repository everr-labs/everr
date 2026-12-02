import { PageHeader } from "@everr/ui/components/page-layout";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@everr/ui/components/card";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch } from "lucide-react";
import { useCallback } from "react";
import { GithubInstall } from "#app/components/github-install.tsx";
import { getGithubAppInstallStatus } from "#app/data/github.ts";

export const githubInstallStatusOptions = appQueryOptions({
  queryKey: ["github", "install-status"],
  queryFn: () => getGithubAppInstallStatus(),
  staleTime: 5 * 60_000,
});

export function GithubPage() {
  const queryClient = useQueryClient();
  const { data: installations } = useQuery(githubInstallStatusOptions);
  const installed = installations?.some((installation) => installation.installed) ?? false;

  const handleInstalled = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: githubInstallStatusOptions.queryKey });
  }, [queryClient]);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader
        title="GitHub"
        lede="Connect GitHub to send workflow runs to this organization."
        icon={GitBranch}
      />

      <Card>
        <CardHeader>
          <CardTitle>GitHub App</CardTitle>
          <CardDescription>
            The installation is scoped to the active Everr organization.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* oxlint-disable-next-line typescript/no-misused-promises -- Preserve the installed callback promise and identity. */}
          <GithubInstall installed={installed} onInstalled={handleInstalled} />
        </CardContent>
      </Card>
    </div>
  );
}
