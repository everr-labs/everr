import { useRouteContext, useRouterState, useSearch } from "@tanstack/react-router";
import { FileQuestion } from "lucide-react";
import { useEffect, useMemo } from "react";
import { DashboardProvider } from "#app/components/dashboards/use-dashboard.tsx";
import { SharedTimeCursorProvider } from "#app/components/dashboards/visualizations/shared-time-cursor.tsx";
import { useHasVisibleVariables, VariableBar } from "#app/components/dashboards/variable-bar.tsx";
import { lastViewedRunbook } from "#app/data/runbooks/last-viewed.ts";
import { runbookOptions } from "#app/data/runbooks/options.ts";
import { useSuspenseQueryOrNotFound } from "#app/lib/use-suspense-query-or-not-found.ts";
import {
  findPage,
  makeRunbookLinkResolver,
  pageNavTree,
  toDashboardDocument,
} from "#app/data/runbooks/pages.ts";
import { RunbookMarkdown } from "./runbook-markdown";
import { RunbookPagesNav } from "./runbook-pages-nav";

export function RunbookViewer({
  project,
  slug,
  pagePath,
}: {
  project: string;
  slug: string;
  /** "" = index page; "a/b" = nested page path from the splat. */
  pagePath: string;
}) {
  const { preview } = useSearch({
    from: "/_authenticated/_organization/_dashboard",
  });
  // The runbook is immutable (gitops, read-only), so the query cache is the
  // single source of truth; the route loader has already ensured the data.
  const {
    data: { document: runbook },
  } = useSuspenseQueryOrNotFound(runbookOptions(project, slug, preview));
  const page = useMemo(() => findPage(runbook.spec, pagePath), [runbook.spec, pagePath]);
  // Memoized with the rest: a fresh tree would re-render every link in the
  // pages nav on any render of this component.
  const tree = useMemo(() => pageNavTree(runbook.spec), [runbook.spec]);
  // Build the link resolver once per runbook: it captures the page-path set
  // and file map so each rendered link doesn't re-walk the spec tree.
  const resolveLink = useMemo(() => makeRunbookLinkResolver(runbook.spec), [runbook.spec]);
  // Memoize the adapted document so the DashboardProvider value is stable across
  // re-renders; a fresh object would re-render every useDashboard consumer
  // (variable bar, panel queries, panels).
  const dashboardDocument = useMemo(
    () => toDashboardDocument(runbook, project, slug),
    [runbook, project, slug],
  );
  // Bind the resolver to the current page (its source file, for file links,
  // and its path, for "../" links) once, so RunbookMarkdown gets a stable
  // callback (a fresh closure each render would re-render anchors).
  const pageFile = page?.file;
  const resolvePageLink = useMemo(
    () => (href: string) => resolveLink(href, pageFile, pagePath),
    [resolveLink, pageFile, pagePath],
  );

  return (
    <DashboardProvider document={dashboardDocument}>
      <RunbookVariables />
      <RecordLastViewed
        project={project}
        slug={slug}
        // A page the runbook doesn't have is not somewhere to send anyone back
        // to, so remember the runbook alone rather than the way in here.
        pagePath={page ? pagePath : ""}
      />
      {tree.length > 0 && (
        <RunbookPagesNav
          project={project}
          slug={slug}
          indexTitle={runbook.spec.display?.name ?? slug}
          tree={tree}
          // Keep the requested path even when the page is missing: it matches
          // no nav entry, so nothing is marked current, rather than falling
          // back to "" and wrongly marking the index while the pane shows
          // page-not-found.
          activePath={pagePath}
        />
      )}
      {/* The reading measure is the frame's job: the pane centers this column
          (see the runbooks route layout), so nothing here caps its width. */}
      {page ? (
        // Panels on a page share a hover cursor, like on a dashboard.
        <SharedTimeCursorProvider key={pagePath}>
          <RunbookMarkdown
            markdown={page.markdown}
            project={project}
            slug={slug}
            resolveLink={resolvePageLink}
          />
        </SharedTimeCursorProvider>
      ) : (
        <div className="flex flex-col items-center gap-3 py-16 text-muted-foreground">
          <FileQuestion className="size-10" />
          <p className="text-sm">This runbook has no page &ldquo;{pagePath}&rdquo;</p>
        </div>
      )}
    </DashboardProvider>
  );
}

/**
 * Remember what is on screen, so `/runbooks` reopens it. Done from the view
 * rather than the loader because a loader also runs on preload (hovering a
 * link is not reading), and because the heading changes as the reader moves
 * through the page without the loader running at all.
 *
 * Its own component, rendering nothing: subscribing to the hash here keeps a
 * click on a heading from re-rendering the whole runbook to write one line to
 * localStorage.
 */
function RecordLastViewed({
  project,
  slug,
  pagePath,
}: {
  project: string;
  slug: string;
  pagePath: string;
}) {
  const { session } = useRouteContext({
    from: "/_authenticated/_organization",
  });
  const org = session.session.activeOrganizationId;
  const hash = useRouterState({ select: (s) => s.location.hash });
  useEffect(() => {
    lastViewedRunbook.record(org, {
      project,
      slug,
      ...(pagePath ? { page: pagePath } : {}),
      ...(hash ? { hash } : {}),
    });
  }, [org, project, slug, pagePath, hash]);
  return null;
}

/**
 * The runbook's variable pickers, on one control-height baseline like the
 * dashboard toolbar. Split out so it can read the variables from the provider
 * above it, and so nothing renders when the runbook declares none.
 */
function RunbookVariables() {
  if (!useHasVisibleVariables()) return null;
  return (
    <div className="mb-4 flex min-w-0 items-center">
      <VariableBar layout="inline" />
    </div>
  );
}
