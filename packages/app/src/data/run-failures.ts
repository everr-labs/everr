/**
 * Where CI runs failed: the failed job and the step GitHub marked as failed.
 * Shared by the jobs, workflows and CI health queries.
 */
import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import type { FailingStep, RunFailedAt } from "./jobs/schemas";
import { CI_SPAN_CONDITION, STEP_FAILED, STEP_NUMBER, jobRunsSql } from "./run-query-helpers";

/**
 * The first step GitHub marked as failed in each job run of the traces in
 * `{traceIds}` (and with `jobIds`, of those jobs) from `{from}` on, one row
 * per job run: `traceId`, `jobId`, `number` and `name`.
 */
function failingStepsSql({ jobIds }: { jobIds: boolean }) {
  return `SELECT
      TraceId AS traceId,
      toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) AS jobId,
      min(toUInt32OrZero(${STEP_NUMBER})) AS number,
      argMin(SpanName, toUInt32OrZero(${STEP_NUMBER})) AS name
    FROM traces
    WHERE ${CI_SPAN_CONDITION}
      AND TraceId IN {traceIds:Array(String)}
      AND Timestamp >= {from:String}
      ${jobIds ? "AND toString(ResourceAttributes.`cicd.pipeline.task.run.id`) IN {jobIds:Array(String)}" : ""}
      AND ${STEP_FAILED}
    GROUP BY traceId, jobId`;
}

/**
 * The first step GitHub marked as failed in each of these job runs, keyed by
 * `traceId/jobId`. A failed job run with no failed step (it failed before or
 * between steps) is missing. The job runs started at or after `from`.
 */
export async function failingSteps(
  clickhouse: { query: ClickhouseQuery },
  jobs: { traceId: string; jobId: string }[],
  from: string,
) {
  const steps = new Map<string, FailingStep>();
  if (jobs.length === 0) return steps;
  const rows = await clickhouse.query<{
    traceId: string;
    jobId: string;
    number: string;
    name: string;
  }>(failingStepsSql({ jobIds: true }), {
    traceIds: [...new Set(jobs.map((job) => job.traceId))],
    jobIds: [...new Set(jobs.map((job) => job.jobId))],
    from,
  });
  for (const row of rows) {
    steps.set(`${row.traceId}/${row.jobId}`, { number: String(row.number), name: row.name });
  }
  return steps;
}

/**
 * Where each of these failed runs failed, keyed by trace id: its first failed
 * job and the step GitHub marked as failed in it. A run with no failed job is
 * missing. The runs started at or after `from`.
 */
export async function firstFailedJobs(
  clickhouse: { query: ClickhouseQuery },
  traceIds: string[],
  from: string,
) {
  const failedAt = new Map<string, RunFailedAt>();
  if (traceIds.length === 0) return failedAt;
  const rows = await clickhouse.query<{
    traceId: string;
    jobId: string;
    jobName: string;
    stepNumber: string;
    stepName: string;
  }>(
    `SELECT job.traceId AS traceId, job.jobId AS jobId, job.name AS jobName,
        step.number AS stepNumber, step.name AS stepName
      FROM (
        SELECT traceId, jobId, name
        FROM (${jobRunsSql(["TraceId IN {traceIds:Array(String)}", "Timestamp >= {from:String}"])})
        WHERE conclusion = 'failure'
        ORDER BY startMs
        LIMIT 1 BY traceId
      ) AS job
      LEFT JOIN (${failingStepsSql({ jobIds: false })}) AS step USING (traceId, jobId)`,
    { traceIds, from },
  );
  for (const row of rows) {
    // An unmatched join leaves the step's number 0.
    const step = Number(row.stepNumber) > 0;
    failedAt.set(row.traceId, {
      jobId: row.jobId,
      jobName: row.jobName,
      stepNumber: step ? String(row.stepNumber) : undefined,
      stepName: step ? row.stepName : undefined,
    });
  }
  return failedAt;
}
