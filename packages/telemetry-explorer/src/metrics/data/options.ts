import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { appQueryOptions, dataQueryOptions } from "@everr/ui/lib/query-options";
import { REFRESH_KEYED } from "@everr/ui/lib/refresh-epoch";
import { inViewerTimeRange, type TimeRange } from "@everr/ui/lib/time-range";
import { keepPreviousData } from "@tanstack/react-query";
import { z } from "zod";
import type { MetricsRepositoryLike } from "./repository";
import type { MetricSeriesResult } from "./types";
import { MetricKindSchema, MetricTypeSchema } from "./schemas";
import { type ChartClock, clockNow } from "./step";
import type {
  MetricCatalogInput,
  MetricNamesInput,
  MetricExemplarsInput,
  MetricExportIntervalInput,
  MetricMetadataInput,
  MetricSeriesInput,
  MetricSummaryQuantilesInput,
} from "./schemas";

const MetricMetadataSchema = z.object({
  type: MetricTypeSchema,
  unit: z.string(),
  description: z.string(),
  isMonotonic: z.boolean(),
  temporality: z.number(),
});

const MetricCatalogSchema = z.array(
  MetricMetadataSchema.extend({
    name: z.string(),
    points: z.number(),
    lastSeen: z.string(),
  }),
);

const MetricNamesSchema = z.array(
  z.object({ name: z.string(), type: MetricTypeSchema, isMonotonic: z.boolean() }),
);

const BucketMergeNoteSchema = z.object({
  merge: z.enum(["shared", "interpolated"]),
  layouts: z.number(),
});

const MetricSeriesResultSchema = z.object({
  stepSeconds: z.number(),
  buckets: z.array(z.string()),
  series: z.array(
    z.object({ labels: z.array(z.string()), values: z.array(z.number().nullable()) }),
  ),
  totalSeries: z.number(),
  heatmap: z
    .object({
      bounds: z.array(z.number()),
      counts: z.array(z.array(z.number())),
      merged: BucketMergeNoteSchema.optional(),
    })
    .optional(),
  stepFromExport: z.boolean().optional(),
  highestOf: z.number().optional(),
  merged: BucketMergeNoteSchema.optional(),
});

const NO_SERIES: MetricSeriesResult = { stepSeconds: 60, buckets: [], series: [], totalSeries: 0 };

export function metricCatalogOptions(repo: MetricsRepositoryLike, input: MetricCatalogInput) {
  return dataQueryOptions({
    queryKey: ["metrics", "catalog", input] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, [], (timeRange) => repo.catalog({ ...input, timeRange })),
    placeholderData: keepPreviousData,
    persister: localCache.persister(MetricCatalogSchema),
  });
}

export function metricMetadataOptions(repo: MetricsRepositoryLike, input: MetricMetadataInput) {
  return appQueryOptions({
    queryKey: ["metrics", "metadata", input] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, null, (timeRange) =>
        repo.metadata({ ...input, timeRange }),
      ),
    persister: localCache.persister(MetricMetadataSchema.nullable()),
  });
}

export function metricNamesOptions(repo: MetricsRepositoryLike, input: MetricNamesInput) {
  return appQueryOptions({
    queryKey: ["metrics", "names", input] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, [], (timeRange) => repo.names({ ...input, timeRange })),
    placeholderData: keepPreviousData,
    persister: localCache.persister(MetricNamesSchema),
  });
}

/**
 * The kinds of metric in range, for the catalog's Type filter, so it lists
 * only kinds with data, like Service and Environment. Selected kinds stay
 * listed without data, so they can be unticked.
 */
export function metricKindOptions(
  repo: MetricsRepositoryLike,
  input: MetricNamesInput,
  selected: readonly string[],
) {
  return {
    queryKey: ["metrics", "kinds", input] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, [], (timeRange) => repo.kinds({ ...input, timeRange })),
    persister: localCache.persister(z.array(MetricKindSchema)),
    select: (kinds: string[]): string[] => {
      const present = new Set([...kinds, ...selected]);
      return MetricKindSchema.options.filter((kind) => present.has(kind));
    },
  };
}

/**
 * One query of a chart, read on the chart's clock: queries with the same
 * clock share a grid, so each can stay cached while another changes, and a
 * copy of a query reads its source's data.
 */
/** Reads a chart query's range at the chart clock's instant, with its step. */
function onClock<I extends { timeRange: TimeRange }, R>(
  input: I,
  clock: ChartClock,
  empty: R,
  read: (input: I & { step: number }) => Promise<R>,
): Promise<R> {
  return inViewerTimeRange(
    input.timeRange,
    empty,
    (timeRange) => read({ ...input, timeRange, step: clock.step }),
    clockNow(clock),
  );
}

export function metricSeriesOptions(
  repo: MetricsRepositoryLike,
  input: Omit<MetricSeriesInput, "step">,
  clock: ChartClock,
) {
  return dataQueryOptions({
    queryKey: ["metrics", "series", input, clock] as const,
    queryFn: () =>
      onClock(input, clock, NO_SERIES, async (read) => {
        const result = await repo.series(read);
        return clock.fromExport ? { ...result, stepFromExport: true } : result;
      }),
    ...REFRESH_KEYED,
    // The clock's bucket and epoch move on every visit; the chart is its
    // query and step.
    persister: localCache.persisterAs(
      ["metrics", "series", input, clock.step, clock.fromExport],
      MetricSeriesResultSchema,
    ),
  });
}

/** The exemplars of a chart's single query, on the chart's clock so they land on its buckets. */
export function metricExemplarsOptions(
  repo: MetricsRepositoryLike,
  input: Omit<MetricExemplarsInput, "step">,
  clock: ChartClock,
) {
  return dataQueryOptions({
    queryKey: ["metrics", "exemplars", input, clock] as const,
    queryFn: () => onClock(input, clock, [], (read) => repo.exemplars(read)),
    ...REFRESH_KEYED,
  });
}

export function metricSummaryQuantilesOptions(
  repo: MetricsRepositoryLike,
  input: MetricSummaryQuantilesInput,
) {
  return dataQueryOptions({
    queryKey: ["metrics", "summary-quantiles", input] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, [], (timeRange) =>
        repo.summaryQuantiles({ ...input, timeRange }),
      ),
    persister: localCache.persister(z.array(z.number())),
  });
}

export function metricExportIntervalOptions(
  repo: MetricsRepositoryLike,
  input: MetricExportIntervalInput,
) {
  return appQueryOptions({
    queryKey: ["metrics", "export-interval", input] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, null, (timeRange) =>
        repo.exportInterval({ ...input, timeRange }),
      ),
    persister: localCache.persister(z.number().nullable()),
  });
}
