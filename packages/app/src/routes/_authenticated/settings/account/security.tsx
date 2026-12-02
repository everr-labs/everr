import { createFileRoute } from "@tanstack/react-router";
import {
  accountSessionsQueryOptions,
  linkedAccountsQueryOptions,
  mcpConnectionsQueryOptions,
} from "#app/components/account-settings/queries.ts";
import { SecuritySettings } from "#app/components/account-settings/security-settings.tsx";

export const Route = createFileRoute("/_authenticated/settings/account/security")({
  staticData: { breadcrumb: "Security" },
  // Prefetched so the cards render complete. `prefetchQuery` never throws; each
  // card shows its own failure.
  loader: async ({ context: { queryClient, session } }) => {
    await Promise.all([
      queryClient.prefetchQuery(linkedAccountsQueryOptions(session.user.id)),
      queryClient.prefetchQuery(accountSessionsQueryOptions(session.user.id)),
      queryClient.prefetchQuery(mcpConnectionsQueryOptions(session.user.id)),
    ]);
  },
  head: () => ({ meta: [{ title: "Everr - Security" }] }),
  component: SecurityPage,
});

function SecurityPage() {
  const { googleSignInEnabled } = Route.useRouteContext();
  return <SecuritySettings googleSignInEnabled={googleSignInEnabled} />;
}
