import type { RunsRepositoryLike } from "@everr/telemetry-explorer/runs";
import { getRunsHistogram } from "./server";

/** The web app's run volume histogram source, backed by an authenticated server function. */
export const runsRepository: RunsRepositoryLike = {
  histogram: (input) =>
    getRunsHistogram({
      data: {
        timeRange: input.timeRange,
        repos: input.repos,
        branches: input.branches,
        conclusions: input.conclusions,
        workflowNames: input.workflowNames,
        runId: input.runId,
        histogramBuckets: input.histogramBuckets,
        utcOffsetMinutes: input.utcOffsetMinutes,
      },
    }),
};
