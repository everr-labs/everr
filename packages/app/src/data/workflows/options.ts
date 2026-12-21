import { dataQueryOptions } from "@everr/ui/lib/query-options";
import { withViewerTimeRange } from "@everr/ui/lib/time-range";
import type { WorkflowScope } from "../ci-scope";
import type { WorkflowRunsInput } from "./schemas";
import { getWorkflowBranches, getWorkflowRuns, getWorkflowRunTimelines } from "./server";

export const workflowRunTimelinesOptions = (input: WorkflowScope) =>
  dataQueryOptions({
    queryKey: ["workflows", "runTimelines", input],
    queryFn: () => getWorkflowRunTimelines({ data: withViewerTimeRange(input) }),
  });

export const workflowRunsOptions = (input: WorkflowRunsInput) =>
  dataQueryOptions({
    queryKey: ["workflows", "runs", input],
    queryFn: () => getWorkflowRuns({ data: withViewerTimeRange(input) }),
  });

export const workflowBranchesOptions = (input: WorkflowScope) =>
  dataQueryOptions({
    queryKey: ["workflows", "branches", input],
    queryFn: () => getWorkflowBranches({ data: withViewerTimeRange(input) }),
  });
