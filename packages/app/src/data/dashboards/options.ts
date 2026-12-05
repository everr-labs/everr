import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { appQueryOptions, dataQueryOptions } from "@everr/ui/lib/query-options";
import { REFRESH_KEYED } from "@everr/ui/lib/refresh-epoch";
import { type TimeRange, toViewerTimeRange } from "@everr/ui/lib/time-range";
import type { QueryClient } from "@tanstack/react-query";
import * as z from "zod";
import type { PanelQuerySource } from "#app/components/dashboards/query-array.ts";
import type { QueryResultRow } from "#app/components/dashboards/visualizations/index.tsx";
import { PreviewStatusFieldSchema } from "#app/data/previews/overlay.ts";
import { createLimiter } from "#app/lib/limiter.ts";
import { readPanelResponse } from "./columns";
import type { VariableMeta, VariableValues } from "./interpolate";
import {
  getDashboard,
  getTelemetryCapabilities,
  listDashboards,
  runPanelQuery,
  runVariableOptionsQuery,
} from "./server";
import { dashboardSpecSchema } from "./schema";

const dashboardsQueryKey = ["dashboards"] as const;

const dashboardDocumentSchema = z.object({
  document: z.object({
    kind: z.literal("Dashboard"),
    metadata: z.object({ name: z.string(), project: z.string().optional() }),
    spec: dashboardSpecSchema,
  }),
  previewStatus: PreviewStatusFieldSchema,
});

const dashboardListSchema = z.array(
  z.object({
    slug: z.string(),
    project: z.string(),
    name: z.string(),
    folderPath: z.string(),
    previewStatus: PreviewStatusFieldSchema,
  }),
);

const telemetryCapabilitiesSchema = z.array(z.string());

const panelResultSchema = z.object({
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  timeRange: z.object({ from: z.string(), to: z.string() }).optional(),
});

const variableOptionsSchema = z.object({ options: z.array(z.string()), truncated: z.boolean() });

// Cap how many panel queries run at once so a dashboard (or a grid of card
// previews) doesn't fire every panel's query simultaneously. Shared across all
// panels on the page; the rest queue and start in waves as slots free.
const MAX_CONCURRENT_PANEL_QUERIES = 4;
const panelLimiter = createLimiter(MAX_CONCURRENT_PANEL_QUERIES);

export const dashboardOptions = (project: string, slug: string, preview?: string) =>
  appQueryOptions({
    queryKey: [...dashboardsQueryKey, project, slug, preview ?? ""],
    queryFn: () => getDashboard({ data: { project, slug, preview } }),
    // The dashboard document is immutable (gitops); never auto-refetch it (e.g.
    // when a card preview re-enters the viewport). Refresh leaves it alone too,
    // as it reloads only data; a reload picks up an applied change.
    staleTime: Number.POSITIVE_INFINITY,
    persister: localCache.persister(dashboardDocumentSchema),
  });

export const dashboardListOptions = (preview?: string) =>
  appQueryOptions({
    queryKey: [...dashboardsQueryKey, "list", preview ?? ""],
    queryFn: () => listDashboards({ data: { preview } }),
    persister: localCache.persister(dashboardListSchema),
  });

/**
 * Keyed by the exact range the dashboards render, so changing the time range
 * re-grades the built-in list from the same window. Readiness moves when
 * ingestion starts or stops, which is minutes-scale, and the probe scans every
 * signal table, so it stays fresh for five minutes rather than one. It reads
 * telemetry, so a refresh re-grades the list too. The last grading is kept in
 * the browser, so after a reload the list is graded before the probe returns.
 */
export const telemetryCapabilitiesOptions = (from: string, to: string) =>
  dataQueryOptions({
    queryKey: [...dashboardsQueryKey, "capabilities", from, to],
    queryFn: () => getTelemetryCapabilities({ data: toViewerTimeRange({ from, to }) }),
    staleTime: 5 * 60_000,
    persister: localCache.persister(telemetryCapabilitiesSchema),
  });

export const panelQueryOptions = (
  source: PanelQuerySource,
  /** The range the page shows, such as `now-1h` to `now`. */
  pageRange: TimeRange,
  /** `pageRange`, resolved at the instant every panel shares. */
  range: TimeRange,
  /** The page's refresh count, so a refresh refetches a range that resolves the same. */
  epoch: number,
  alignToStep: boolean,
  variables?: VariableValues,
  variableMeta?: VariableMeta,
) =>
  dataQueryOptions({
    queryKey: [
      "panel-query",
      source,
      range,
      epoch,
      alignToStep,
      variables ?? null,
      variableMeta ?? null,
    ],
    queryFn: async ({
      signal,
    }): Promise<{ rows: QueryResultRow[]; timeRange?: { from: string; to: string } }> => {
      // `none` is never enabled, but the queryFn must still type-check.
      if (source.kind === "none") return { rows: [] };
      // The server returns the window rounded to whole seconds, and aligned
      // for a panel drawn over time, which the panel's axis renders.
      const response = await panelLimiter(signal, () =>
        runPanelQuery({
          data: {
            source,
            ...range,
            alignToStep,
            variables,
            variableMeta,
          },
        }),
      );
      return readPanelResponse(response);
    },
    enabled:
      source.kind === "ClickHouseSQL" ? source.sql.trim().length > 0 : source.kind === "TestData",
    // A panel that scrolls out of view and back must not refetch. A refresh
    // moves the instant the range is read at, which gives it a new key.
    ...REFRESH_KEYED,
    // The next visit reads the range at a new instant, so the result is kept
    // under the range the page shows: the visit starts from the last one.
    persister: localCache.persisterAs(
      ["panel-query", source, pageRange, alignToStep, variables ?? null, variableMeta ?? null],
      panelResultSchema,
    ),
  });

export const variableOptionsQueryOptions = (query: string, from?: string, to?: string) =>
  appQueryOptions({
    queryKey: ["variable-options", query, from, to],
    queryFn: () =>
      runVariableOptionsQuery({
        data: { query, ...toViewerTimeRange({ from, to }) },
      }),
    enabled: query.trim().length > 0,
    persister: localCache.persister(variableOptionsSchema),
  });

export const cachedDashboard = (
  queryClient: QueryClient,
  project: string,
  slug: string,
  preview?: string,
) => queryClient.getQueryData(dashboardOptions(project, slug, preview).queryKey);

/** From the cached document, else the cached list row; undefined on a cold deep link. */
export function cachedDashboardName(
  queryClient: QueryClient,
  project: string,
  slug: string,
  preview?: string,
): string | undefined {
  const dashboard = cachedDashboard(queryClient, project, slug, preview);
  if (dashboard) return dashboard.document.spec.display?.name ?? slug;
  return queryClient
    .getQueryData(dashboardListOptions(preview).queryKey)
    ?.find((row) => row.project === project && row.slug === slug)?.name;
}
