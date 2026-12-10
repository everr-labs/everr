import type { QueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { MaximizedPanel, PanelNotFound } from "#app/components/dashboards/maximized-panel.tsx";
import { useDashboard } from "#app/components/dashboards/use-dashboard.tsx";
import { dashboardOptions } from "#app/data/dashboards/options.ts";
import { useCurrentLoaderData } from "#app/lib/use-current-loader-data.ts";
import { ensureCurrentQueryData } from "#app/lib/use-suspense-query-or-not-found.ts";
import { loadPanel, panelBreadcrumb } from "./-panel-route.ts";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_previewable/dashboards/$project/$slug/panel/$panelKey",
)({
  // Carries the dashboard toolbar and its list toggle (see RailFrame).
  staticData: { breadcrumb: panelBreadcrumb, railToggle: true },
  loaderDeps: ({ search: { preview } }) => ({ preview }),
  // Same query the dashboard layout above ensures, so this costs no request.
  loader: {
    // Waits for the loader on a revisit: a panel applied again since the last
    // one is only in the refetched document.
    staleReloadMode: "blocking",
    handler: async ({
      context: { queryClient },
      params: { project, slug, panelKey },
      deps: { preview },
    }) => {
      const document = await dashboardWithPanel(
        queryClient,
        dashboardOptions(project, slug, preview),
        panelKey,
      );
      return loadPanel(document.spec.panels, panelKey);
    },
  },
  component: PanelPage,
  notFoundComponent: PanelNotFoundPage,
});

// A document kept from an earlier visit can predate the panel: fetch the
// current one before calling the panel missing.
async function dashboardWithPanel(
  queryClient: QueryClient,
  options: ReturnType<typeof dashboardOptions>,
  panelKey: string,
) {
  const { document } = await ensureCurrentQueryData(queryClient, options);
  if (document.spec.panels[panelKey]) return document;
  return (await queryClient.fetchQuery({ ...options, staleTime: 0 })).document;
}

function PanelPage() {
  const { project, slug, panelKey } = Route.useParams();
  // The loader can name the panel from the stored document.
  const { panels } = useDashboard().spec;
  useCurrentLoaderData(loadPanel(panels, panelKey));
  return <MaximizedPanel address={{ kind: "own", project, slug }} panelKey={panelKey} />;
}

function PanelNotFoundPage() {
  const { project, slug } = Route.useParams();
  return <PanelNotFound address={{ kind: "own", project, slug }} />;
}
