import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { dataInfiniteQueryOptions, dataQueryOptions } from "@everr/ui/lib/query-options";
import { inViewerTimeRange, viewerBucketWindow } from "@everr/ui/lib/time-range";
import { z } from "zod";
import {
  LogLevelSchema,
  type LogHistogramInput,
  type LogIdentity,
  type LogsExplorerInput,
  type LogsTotalsInput,
  type LogsTotalsResult,
} from "../schemas";
import type { LogsRepositoryLike } from "./repository";

const NO_LOGS_TOTALS: LogsTotalsResult = {
  totalCount: 0,
  levelCounts: { error: 0, warning: 0, info: 0, debug: 0, trace: 0, unknown: 0 },
};

const LogsTotalsSchema = z.object({
  totalCount: z.number(),
  levelCounts: z.record(LogLevelSchema, z.number()),
});

const LogHistogramSchema = z.array(
  z.object({
    timestamp: z.string(),
    endTimestamp: z.string(),
    total: z.number(),
    error: z.number(),
    warning: z.number(),
    info: z.number(),
    debug: z.number(),
    trace: z.number(),
    unknown: z.number(),
  }),
);

export type LogsExplorerInfiniteInput = Omit<LogsExplorerInput, "offset">;

export function logsExplorerInfiniteOptions(
  repo: LogsRepositoryLike,
  input: LogsExplorerInfiniteInput,
) {
  return dataInfiniteQueryOptions({
    queryKey: ["logs", "explorer", "infinite", input] as const,
    queryFn: ({ pageParam }: { pageParam: number }) =>
      inViewerTimeRange(input.timeRange, { logs: [] }, (timeRange) =>
        repo.explorer({ ...input, timeRange, offset: pageParam }),
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage) return undefined;
      if (lastPage.logs.length < input.limit) return undefined;
      return allPages.reduce((count, page) => count + page.logs.length, 0);
    },
  });
}

export function logsTotalsOptions(repo: LogsRepositoryLike, input: LogsTotalsInput) {
  return dataQueryOptions({
    queryKey: ["logs", "totals", input],
    queryFn: () =>
      inViewerTimeRange(input.timeRange, NO_LOGS_TOTALS, (timeRange) =>
        repo.totals({ ...input, timeRange }),
      ),
    persister: localCache.persister(LogsTotalsSchema),
  });
}

export function logDetailOptions(repo: LogsRepositoryLike, identity: LogIdentity) {
  return dataQueryOptions({
    queryKey: ["logs", "detail", identity],
    queryFn: () => repo.detail(identity),
  });
}

export function logsHistogramOptions(
  repo: LogsRepositoryLike,
  input: Omit<LogHistogramInput, "utcOffsetMinutes">,
) {
  return dataQueryOptions({
    // The viewer's zone sets where the buckets start, so a stored result is
    // read back only in the zone it was fetched in.
    queryKey: ["logs", "histogram", input, Intl.DateTimeFormat().resolvedOptions().timeZone],
    queryFn: () =>
      inViewerTimeRange(input.timeRange, [], () =>
        repo.histogram({ ...input, ...viewerBucketWindow(input.timeRange) }),
      ),
    persister: localCache.persister(LogHistogramSchema),
  });
}
