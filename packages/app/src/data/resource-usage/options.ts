import { dataQueryOptions } from "@everr/ui/lib/query-options";
import { withViewerTimeRange } from "@everr/ui/lib/time-range";
import type { WorkflowScope } from "../ci-scope";
import { getJobResourceUsage, getRunResourcePeaks, getWorkflowJobResources } from "./server";

export const jobResourceUsageOptions = (input: { traceId: string; jobId: string }) =>
  // oxlint-disable-next-line query/exhaustive-deps -- DI repo / input already in key; not a real missing dep
  dataQueryOptions({
    queryKey: ["runs", "jobResourceUsage", input.traceId, input.jobId],
    queryFn: () => getJobResourceUsage({ data: input }),
  });

export const runResourcePeaksOptions = (runId: string) =>
  dataQueryOptions({
    queryKey: ["runs", "resourcePeaks", runId],
    queryFn: () => getRunResourcePeaks({ data: { runId } }),
  });

export const workflowJobResourcesOptions = (input: WorkflowScope) =>
  dataQueryOptions({
    queryKey: ["workflows", "jobResources", input],
    queryFn: () => getWorkflowJobResources({ data: withViewerTimeRange(input) }),
  });
