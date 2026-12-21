import { parseExactTimeRange } from "@everr/ui/lib/time-range";
import { resultHistogram } from "../runs-list/server";
import { failingSteps } from "../run-failures";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import {
  JobScopeSchema,
  type WorkflowScope,
  WorkflowScopeSchema,
  scopeConditions,
  scopeParams,
} from "../ci-scope";
import { type JobRunRow, jobQueuedMs, jobRunsSql } from "../run-query-helpers";
import { type FailureGroup, JobHistogramInputSchema, type JobRunItem } from "./schemas";

/** How many recent failures the failure groups are read from. */
const MAX_FAILURES = 300;

/** The workflow's job runs in the range, optionally of one job. */
function workflowJobRuns(input: WorkflowScope) {
  return {
    sql: jobRunsSql(scopeConditions(input, { jobs: true })),
    params: scopeParams(input),
  };
}

/**
 * The workflow's (or one job's) failures in the range, grouped by job and the
 * step GitHub marked as failed, most frequent first.
 */
export const getFailureGroups = createAuthenticatedServerFn({ method: "GET" })
  .validator(WorkflowScopeSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const { sql, params } = workflowJobRuns(data);
    const failed = await clickhouse.query<JobRunRow>(
      `SELECT * FROM (${sql}) WHERE conclusion = 'failure' ORDER BY startMs DESC LIMIT {limit:UInt32}`,
      { ...params, limit: MAX_FAILURES },
    );
    const steps = await failingSteps(clickhouse, failed, params.from);

    const groups = new Map<string, FailureGroup>();
    // Newest first, so a group's first failure seen is its latest.
    for (const job of failed) {
      const step = steps.get(`${job.traceId}/${job.jobId}`);
      const key = `${job.name}\n${step?.name ?? ""}`;
      const startMs = Number(job.startMs);
      const group = groups.get(key);
      if (group) {
        group.count += 1;
        group.firstSeenMs = startMs;
        if (!group.branches.includes(job.branch)) group.branches.push(job.branch);
      } else {
        groups.set(key, {
          jobName: job.name,
          stepName: step?.name,
          count: 1,
          branches: [job.branch],
          firstSeenMs: startMs,
          lastSeenMs: startMs,
          latest: {
            traceId: job.traceId,
            jobId: job.jobId,
            runId: job.runId,
            stepNumber: step?.number,
          },
        });
      }
    }
    return [...groups.values()].sort(
      (a, b) => b.count - a.count || b.lastSeenMs - a.lastSeenMs,
    ) satisfies FailureGroup[];
  });

/** One job's results over time, stacked by conclusion, as the runs histogram shows them. */
export const getJobHistogram = createAuthenticatedServerFn({ method: "GET" })
  .validator(JobHistogramInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const { sql, params } = workflowJobRuns(data);
    const { fromDate, toDate } = parseExactTimeRange(data.timeRange);
    return resultHistogram(clickhouse, {
      sql: `SELECT fromUnixTimestamp64Milli(toInt64(startMs)) AS startedAt, conclusion FROM (${sql})`,
      params,
      fromDate,
      toDate,
      histogramBuckets: data.histogramBuckets,
      utcOffsetMinutes: data.utcOffsetMinutes,
    });
  });

/** One job's latest runs, with the step each failed one failed at. */
export const getJobRecentRuns = createAuthenticatedServerFn({ method: "GET" })
  .validator(JobScopeSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const { sql, params } = workflowJobRuns(data);
    const rows = await clickhouse.query<JobRunRow>(
      `SELECT * FROM (${sql}) ORDER BY startMs DESC LIMIT 50`,
      params,
    );
    const steps = await failingSteps(
      clickhouse,
      rows.filter((row) => row.conclusion === "failure"),
      params.from,
    );
    return rows.map((row) => ({
      traceId: row.traceId,
      jobId: row.jobId,
      runId: row.runId,
      runAttempt: Number(row.runAttempt) || 1,
      branch: row.branch,
      conclusion: row.conclusion,
      startMs: Number(row.startMs),
      durationMs: Number(row.durationMs),
      queuedMs: jobQueuedMs(row.queuedMs),
      failingStep: steps.get(`${row.traceId}/${row.jobId}`),
    })) satisfies JobRunItem[];
  });
