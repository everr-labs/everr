import {
  ExactTimeRangeSchema,
  parseExactTimeRange,
  toClickHouseDateTime,
} from "@everr/ui/lib/time-range";
import { z } from "zod";
import { nonEmptyResourceAttribute, resourceAttributeEquals } from "./run-query-helpers";

/** What a CI page looks at: a time range, over all CI or one repository, workflow or job. */
export const CiScopeSchema = z.object({
  timeRange: ExactTimeRangeSchema,
  repo: z.string().optional(),
  workflowName: z.string().optional(),
  jobName: z.string().optional(),
});
export type CiScope = z.infer<typeof CiScopeSchema>;

/** One workflow, or one of its jobs. */
export const WorkflowScopeSchema = CiScopeSchema.extend({
  repo: z.string(),
  workflowName: z.string(),
});
export type WorkflowScope = z.infer<typeof WorkflowScopeSchema>;

/** One job of a workflow. */
export const JobScopeSchema = WorkflowScopeSchema.extend({ jobName: z.string() });
export type JobScope = z.infer<typeof JobScopeSchema>;

/**
 * The query parameters `scopeConditions` reads: the range (`from`, `to`, and
 * `fromMs`), the range of the same length just before it (from
 * `previousFrom`), and the scope's repository, workflow and job.
 */
export function scopeParams(scope: CiScope) {
  const { fromDate, toDate } = parseExactTimeRange(scope.timeRange);
  const fromMs = fromDate.getTime();
  return {
    previousFrom: toClickHouseDateTime(new Date(2 * fromMs - toDate.getTime())),
    from: toClickHouseDateTime(fromDate),
    fromMs,
    to: toClickHouseDateTime(toDate),
    toMs: toDate.getTime(),
    repo: scope.repo ?? "",
    workflowName: scope.workflowName ?? "",
    jobName: scope.jobName ?? "",
  };
}

/**
 * Conditions on CI spans that keep the scope's: in the range (or from the
 * start of the period before it, with `previous`), of its repository and
 * workflow (any with both, when it has none), and with `jobs`, of its job.
 */
export function scopeConditions(
  scope: CiScope,
  { jobs = false, previous = false }: { jobs?: boolean; previous?: boolean } = {},
): string[] {
  return [
    previous ? "Timestamp >= {previousFrom:String}" : "Timestamp >= {from:String}",
    "Timestamp <= {to:String}",
    scope.repo
      ? resourceAttributeEquals("vcs.repository.name", "repo")
      : nonEmptyResourceAttribute("vcs.repository.name"),
    scope.workflowName
      ? resourceAttributeEquals("cicd.pipeline.name", "workflowName")
      : nonEmptyResourceAttribute("cicd.pipeline.name"),
    ...(jobs && scope.jobName
      ? [resourceAttributeEquals("cicd.pipeline.task.name", "jobName")]
      : []),
  ];
}
