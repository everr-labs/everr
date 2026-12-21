import { dataQueryOptions } from "@everr/ui/lib/query-options";
import {
  inViewerTimeRange,
  viewerBucketWindow,
  withViewerTimeRange,
} from "@everr/ui/lib/time-range";
import type { JobScope, WorkflowScope } from "../ci-scope";
import { getFailureGroups, getJobHistogram, getJobRecentRuns } from "./server";

export const failureGroupsOptions = (input: WorkflowScope) =>
  dataQueryOptions({
    queryKey: ["jobs", "failureGroups", input],
    queryFn: () => getFailureGroups({ data: withViewerTimeRange(input) }),
  });

export const jobRecentRunsOptions = (input: JobScope) =>
  dataQueryOptions({
    queryKey: ["jobs", "recentRuns", input],
    queryFn: () => getJobRecentRuns({ data: withViewerTimeRange(input) }),
  });

export const jobHistogramOptions = (input: JobScope & { histogramBuckets: number }) =>
  dataQueryOptions({
    queryKey: ["jobs", "histogram", input],
    queryFn: () => {
      // One "now" for the check and the window, so both read the same range.
      const now = new Date();
      return inViewerTimeRange(
        input.timeRange,
        [],
        () => getJobHistogram({ data: { ...input, ...viewerBucketWindow(input.timeRange, now) } }),
        now,
      );
    },
  });
