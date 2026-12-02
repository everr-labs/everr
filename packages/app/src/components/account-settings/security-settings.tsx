import { PageHeader } from "@everr/ui/components/page-layout";
import { RetryError } from "@everr/ui/components/retry-error";
import { Skeleton } from "@everr/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { GoogleConnection } from "#app/components/account-settings/google-connection.tsx";
import { McpConnectionsSettings } from "#app/components/account-settings/mcp-connections-settings.tsx";
import { PasswordSettings } from "#app/components/account-settings/password-settings.tsx";
import { linkedAccountsQueryOptions } from "#app/components/account-settings/queries.ts";
import { SessionsSettings } from "#app/components/account-settings/sessions-settings.tsx";
import { authClient } from "#app/lib/auth-client.ts";

export function SecuritySettings({ googleSignInEnabled }: { googleSignInEnabled: boolean }) {
  const { data: session } = authClient.useSession();
  const accounts = useQuery(linkedAccountsQueryOptions(session?.user.id ?? ""));

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
      <PageHeader
        title="Security"
        lede="Manage how you sign in, your active sessions, and connected clients."
      />

      {session?.user && (
        <>
          {accounts.isPending && <Skeleton className="h-40" aria-label="Loading sign-in methods" />}
          {accounts.isError && (
            <RetryError
              variant="inline"
              title="Could not load sign-in methods"
              message={accounts.error.message}
              onRetry={() => void accounts.refetch()}
            />
          )}
          {accounts.data && (
            <>
              <PasswordSettings
                key={session.user.id}
                hasPassword={accounts.data.some((account) => account.providerId === "credential")}
              />
              {googleSignInEnabled && (
                <GoogleConnection
                  linked={accounts.data.some((account) => account.providerId === "google")}
                />
              )}
            </>
          )}
          <SessionsSettings
            key={session.session.id}
            userId={session.user.id}
            email={session.user.email}
            hasPassword={
              accounts.data?.some((account) => account.providerId === "credential") ?? true
            }
            currentSessionId={session.session.id}
          />
          <McpConnectionsSettings userId={session.user.id} />
        </>
      )}
    </div>
  );
}
