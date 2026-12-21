import { jobCost } from "#app/lib/runner-pricing.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import { scopeConditions, scopeParams, WorkflowScopeSchema } from "../ci-scope";
import { firstFailedJobs } from "../run-failures";
import {
  type JobRunRow,
  jobQueuedMs,
  jobRunsSql,
  type RunRootRow,
  runStartedAt,
  runDurationMs,
  runRootsSql,
  toRunSummary,
  RAN,
} from "../run-query-helpers";
import { type WorkflowRunGantt, type WorkflowRunItem, WorkflowRunsInputSchema } from "./schemas";

// How many recent completed runs the Gantt lets you page through.
const GANTT_RUN_LIMIT = 12;

export const getWorkflowRunTimelines = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(WorkflowScopeSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const params = scopeParams(data);

    // The most recent runs that ran (a skipped run has no jobs to draw).
    const runRows = await clickhouse.query<RunRootRow>(
      `
			SELECT *
			FROM (${runRootsSql(scopeConditions(data))})
			WHERE ${RAN}
			ORDER BY startedAt DESC, traceId
			LIMIT {limit:UInt32}
		`,
      { ...params, limit: GANTT_RUN_LIMIT },
    );

    if (runRows.length === 0) return [] satisfies WorkflowRunGantt[];

    // The jobs of every selected run, in one pass.
    const jobRows = await clickhouse.query<JobRunRow>(
      `SELECT * FROM (${jobRunsSql(["Timestamp >= {from:String}", "TraceId IN {traceIds:Array(String)}"])})
        ORDER BY startMs ASC`,
      { traceIds: runRows.map((r) => r.traceId), from: params.from },
    );

    const jobsByTrace = new Map<string, WorkflowRunGantt["jobs"]>();
    for (const row of jobRows) {
      const durationMs = Number(row.durationMs);
      const list = jobsByTrace.get(row.traceId) ?? [];
      list.push({
        jobId: row.jobId,
        name: row.name || "job",
        conclusion: row.conclusion || "unknown",
        startMs: Number(row.startMs),
        durationMs,
        queuedMs: jobQueuedMs(row.queuedMs),
        estimatedCost: jobCost(row.labels, durationMs),
      });
      jobsByTrace.set(row.traceId, list);
    }

    const timelines: WorkflowRunGantt[] = [];
    for (const run of runRows) {
      const jobs = jobsByTrace.get(run.traceId);
      if (!jobs || jobs.length === 0) continue;
      timelines.push({
        runId: run.runId,
        traceId: run.traceId,
        runAttempt: Number(run.runAttempt),
        conclusion: run.conclusion,
        timestamp: runStartedAt(run),
        startMs: Number(run.startedAtMs),
        wallClockMs: runDurationMs(run),
        estimatedCost: jobs.every((job) => job.estimatedCost !== undefined)
          ? jobs.reduce((sum, job) => sum + (job.estimatedCost ?? 0), 0)
          : undefined,
        jobs,
      });
    }

    return timelines satisfies WorkflowRunGantt[];
  });

/** How many runs the Runs tab lists. */
const RUNS_LIMIT = 100;

/** The workflow's latest runs in the range, newest first, with where the failed ones failed. */
export const getWorkflowRuns = createAuthenticatedServerFn({ method: "GET" })
  .validator(WorkflowRunsInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const params = scopeParams(data);
    const rows = await clickhouse.query<RunRootRow>(
      `SELECT * FROM (${runRootsSql(scopeConditions(data))})
        WHERE ({branch:String} = '' OR branch = {branch:String})
          AND ({conclusion:String} = '' OR conclusion = {conclusion:String})
        ORDER BY startedAtMs DESC
        LIMIT {limit:UInt32}`,
      {
        ...params,
        branch: data.branch ?? "",
        conclusion: data.conclusion ?? "",
        limit: RUNS_LIMIT,
      },
    );
    const failedAt = await firstFailedJobs(
      clickhouse,
      rows.filter((row) => row.conclusion === "failure").map((row) => row.traceId),
      params.from,
    );
    return rows.map((row) => ({
      ...toRunSummary(row),
      failedAt: failedAt.get(row.traceId),
    })) satisfies WorkflowRunItem[];
  });

/** The branches the workflow ran on in the range, most runs first, to filter its runs by. */
export const getWorkflowBranches = createAuthenticatedServerFn({ method: "GET" })
  .validator(WorkflowScopeSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const rows = await clickhouse.query<{ branch: string }>(
      `SELECT branch FROM (${runRootsSql(scopeConditions(data))})
        WHERE branch != ''
        GROUP BY branch
        ORDER BY count() DESC, branch`,
      scopeParams(data),
    );
    return rows.map((row) => row.branch);
  });
