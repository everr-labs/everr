import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import gridLayoutCSS from "react-grid-layout/css/styles.css?url";
import gridLayoutOverridesCSS from "#app/components/dashboards/dashboard-grid.css?url";
import { DashboardNotFound } from "#app/components/dashboards/dashboard-not-found.tsx";
import { DashboardProvider } from "#app/components/dashboards/use-dashboard.tsx";
import { lastViewedDashboard } from "#app/data/dashboards/last-viewed.ts";
import { cachedDashboardName, dashboardOptions } from "#app/data/dashboards/options.ts";
import type { getDashboard } from "#app/data/dashboards/server.ts";
import { dashboardTimeDefaults } from "#app/data/dashboards/time-defaults.ts";
import { useCurrentLoaderData } from "#app/lib/use-current-loader-data.ts";
import {
  ensureCurrentQueryData,
  useSuspenseQueryOrNotFound,
} from "#app/lib/use-suspense-query-or-not-found.ts";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_previewable/dashboards/$project/$slug",
)({
  staticData: {
    breadcrumb: (
      match: {
        params: { project: string; slug: string };
        search: { preview?: string };
        loaderData?: { name: string };
      },
      { queryClient },
    ) => {
      const { project, slug } = match.params;
      const name =
        match.loaderData?.name ??
        cachedDashboardName(queryClient, project, slug, match.search.preview);
      return [
        { label: "Dashboards", link: <Link to="/dashboards" /> },
        { label: name ?? "Dashboard", unresolved: name === undefined },
      ];
    },
  },
  loaderDeps: ({ search: { preview } }) => ({ preview }),

  component: DashboardLayout,
  notFoundComponent: DashboardNotFound,
  // Preview is app-wide search state; declaring it as a loader dep keeps the
  // prefetch keyed to the same (project, slug, preview) the component reads, so
  // switching previews refetches instead of serving the wrong overlay.
  loader: {
    // Waits for the loader on a revisit, as useSuspenseQueryOrNotFound needs.
    staleReloadMode: "blocking",
    handler: async ({
      context: { queryClient, session },
      params: { project, slug },
      deps: { preview },
      preload,
    }) => {
      // A missing dashboard throws notFound() from the server fn (→ notFound UI);
      // any other failure propagates to the error boundary instead of being
      // masked as not-found.
      const dashboard = await ensureCurrentQueryData(
        queryClient,
        dashboardOptions(project, slug, preview),
      );
      // Preloads (link hover) run this loader too; only a committed navigation
      // counts as "viewed".
      if (!preload)
        lastViewedDashboard.record(session.session.activeOrganizationId, {
          kind: "own",
          project,
          slug,
        });
      // Expose the dashboard's duration/refreshInterval as route time defaults so
      // the time-range hooks seed the picker and panels from the first render —
      // no post-mount URL write, so panels never query the wrong window first.
      // `previewStatus` rides the loaderData up to the `_previewable` layout, which
      // reads the deepest match carrying it to tone the shared preview pill.
      return dashboardRouteData(dashboard, slug);
    },
  },
  head: () => ({
    meta: [{ title: "Everr - Dashboard" }],
    links: [
      {
        rel: "stylesheet",
        href: gridLayoutCSS,
      },
      {
        rel: "stylesheet",
        href: gridLayoutOverridesCSS,
      },
    ],
  }),
});

function dashboardRouteData(
  { document, previewStatus }: Awaited<ReturnType<typeof getDashboard>>,
  slug: string,
) {
  return {
    name: document.spec.display?.name ?? slug,
    previewStatus,
    timeDefaults: dashboardTimeDefaults(document.spec),
  };
}

/**
 * Layout for the grid (index) and the maximized-panel page below it: both draw
 * the same document, so the loader, the time defaults and the provider live
 * here once.
 */
function DashboardLayout() {
  const { project, slug } = Route.useParams();
  const { preview } = Route.useSearch();
  // The dashboard is immutable (gitops, read-only), so the query cache is the
  // single source of truth; the loader has already ensured the data.
  const { data } = useSuspenseQueryOrNotFound(dashboardOptions(project, slug, preview));
  // The loader can read the stored document, and the live one can differ.
  useCurrentLoaderData(dashboardRouteData(data, slug));
  return (
    <DashboardProvider document={data.document}>
      <Outlet />
    </DashboardProvider>
  );
}
