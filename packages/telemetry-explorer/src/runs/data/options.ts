import { dataQueryOptions } from "@everr/ui/lib/query-options";
import { inViewerTimeRange, viewerBucketWindow } from "@everr/ui/lib/time-range";
import type { RunsHistogramInput } from "../schemas";
import type { RunsRepositoryLike } from "./repository";

export function runsHistogramOptions(
  repo: RunsRepositoryLike,
  input: Omit<RunsHistogramInput, "utcOffsetMinutes">,
) {
  return dataQueryOptions({
    queryKey: ["runs", "histogram", input] as const,
    queryFn: () => {
      // One "now" for the check and the window, so both read the same range.
      const now = new Date();
      return inViewerTimeRange(
        input.timeRange,
        [],
        () => repo.histogram({ ...input, ...viewerBucketWindow(input.timeRange, now) }),
        now,
      );
    },
  });
}
