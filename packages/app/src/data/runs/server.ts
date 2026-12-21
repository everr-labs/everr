import { toClickHouseDateTime } from "@everr/ui/lib/time-range";
import { z } from "zod";
import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import { normalizeTimestampToUtc } from "#app/lib/formatting.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import {
  JOB_QUEUED_MS,
  type JobRunRow,
  jobQueuedMs,
  jobRunsSql,
  resourceAttributeEquals,
  type RunRootRow,
  runStartedAt,
  runDurationMs,
  runRootsSql,
  toRunSummary,
  STEP_FAILED,
  STEP_NUMBER,
  IN_TRACE_WINDOW,
  TRACE_WINDOW,
} from "../run-query-helpers";
import { failingSteps } from "../run-failures";
import type { Job, LogEntry, Run, RunHistory, Span, Step } from "./schemas";

/** How many earlier runs of the workflow a run is compared with. */
const HISTORY_RUNS = 20;

const DEFAULT_LOG_PAGE_SIZE = 1000;

const MAX_LOG_PAGE_SIZE = 5000;

function mapLogRow(row: { timestamp: string; body: string | null }): LogEntry {
  return {
    timestamp: normalizeTimestampToUtc(row.timestamp),
    body: row.body ?? "",
  };
}

type StepLogsJobFilter = { jobName: string; jobId?: never } | { jobId: string; jobName?: never };

type StepLogsParams = StepLogsJobFilter & {
  traceId: string;
  stepNumber: string;
  egrep?: string;
};

function buildJobFilterClause(params: StepLogsJobFilter): {
  clause: string;
  queryParam: Record<string, string>;
} {
  if (params.jobName !== undefined) {
    return {
      clause: "AND toString(ScopeAttributes.`cicd.pipeline.task.name`) = {jobName:String}",
      queryParam: { jobName: params.jobName },
    };
  }
  return {
    clause: "AND toString(ScopeAttributes.`cicd.pipeline.task.run.id`) = {jobId:String}",
    queryParam: { jobId: params.jobId },
  };
}

async function countStepLogs(
  clickhouse: {
    query: ClickhouseQuery;
  },
  params: StepLogsParams,
): Promise<number> {
  const { clause: jobClause, queryParam: jobParam } = buildJobFilterClause(params);
  const egrepClause = params.egrep ? "\n      AND match(Body, {egrep:String})" : "";
  const sql = `
    SELECT count() as cnt
    FROM logs
    WHERE TraceId = {traceId:String}
      ${jobClause}
      AND toString(LogAttributes.\`everr.github.workflow_job_step.number\`) = {stepNumber:String}${egrepClause}
  `;
  const queryParams: Record<string, string> = {
    traceId: params.traceId,
    stepNumber: params.stepNumber,
    ...jobParam,
  };
  if (params.egrep) {
    queryParams.egrep = params.egrep;
  }
  const result = await clickhouse.query<{ cnt: string }>(sql, queryParams);
  return result.length > 0 ? Number(result[0].cnt) : 0;
}

async function getRawStepLogs(
  clickhouse: {
    query: ClickhouseQuery;
  },
  params: StepLogsParams & {
    maxLines?: number;
    offsetLines?: number;
    useTail?: boolean;
  },
): Promise<LogEntry[]> {
  const { clause: jobClause, queryParam: jobParam } = buildJobFilterClause(params);
  const order = params.useTail ? "DESC" : "ASC";
  const limitClause = typeof params.maxLines === "number" ? "LIMIT {maxLines:UInt32}" : "";
  const offsetClause = typeof params.offsetLines === "number" ? "OFFSET {offsetLines:UInt32}" : "";
  const egrepClause = params.egrep ? "\n\t\t\tAND match(Body, {egrep:String})" : "";
  const sql = `
		SELECT
			Timestamp as timestamp,
			Body as body
		FROM logs
		WHERE TraceId = {traceId:String}
			${jobClause}
			AND toString(LogAttributes.\`everr.github.workflow_job_step.number\`) = {stepNumber:String}${egrepClause}
		ORDER BY Timestamp ${order}
		${limitClause}
		${offsetClause}
	`;

  const result = await clickhouse.query<{
    timestamp: string;
    body: string | null;
  }>(sql, {
    traceId: params.traceId,
    stepNumber: params.stepNumber,
    ...jobParam,
    maxLines: params.maxLines,
    offsetLines: params.offsetLines,
    egrep: params.egrep,
  });

  const logs = result.map(mapLogRow);

  return params.useTail ? logs.reverse() : logs;
}

export const getRunDetails = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(z.string())
  .handler(async ({ data: traceId, context: { clickhouse } }) => {
    const rows = await clickhouse.query<RunRootRow>(
      `${TRACE_WINDOW}
${runRootsSql(["TraceId = {traceId:String}", IN_TRACE_WINDOW])}`,
      {
        traceId,
      },
    );

    const row = rows[0];
    if (!row) return null;

    const pullRequestUrls = row.pullRequestUrls.split(";").filter(Boolean);

    return {
      traceId,
      runId: row.runId,
      runAttempt: Number(row.runAttempt),
      repo: row.repo,
      branch: row.branch,
      conclusion: row.conclusion,
      workflowName: row.workflowName || "Workflow",
      timestamp: runStartedAt(row),
      startMs: Number(row.startedAtMs),
      durationMs: runDurationMs(row),
      headSha: row.headSha,
      title: row.displayTitle,
      sender: row.sender,
      htmlUrl: row.htmlUrl || undefined,
      pullRequestUrls: pullRequestUrls.length ? pullRequestUrls : undefined,
    } satisfies Run;
  });

export const getRunJobs = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(z.string())
  .handler(async ({ data: traceId, context: { clickhouse } }) => {
    const rows = await clickhouse.query<{
      jobId: string;
      name: string;
      conclusion: string;
      durationMs: string;
      firstFailingStep: string;
      startMs: string;
      queuedMs: string | null;
    }>(
      `${TRACE_WINDOW}
        SELECT
          toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) as jobId,
          anyLast(toString(ResourceAttributes.\`cicd.pipeline.task.name\`)) as name,
          anyLast(toString(ResourceAttributes.\`cicd.pipeline.task.run.result\`)) as conclusion,
          max(Duration) / 1000000 as durationMs,
          min(toUnixTimestamp64Milli(Timestamp)) as startMs,
          ${JOB_QUEUED_MS} as queuedMs,
          minIf(
            toUInt32OrZero(${STEP_NUMBER}),
            ${STEP_FAILED}
          ) as firstFailingStep
        FROM traces
        WHERE TraceId = {traceId:String}
          AND ${IN_TRACE_WINDOW}
          AND toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) != ''
        GROUP BY jobId
        ORDER BY min(Timestamp)`,
      { traceId },
    );

    return rows.map((row) => ({
      jobId: row.jobId,
      name: row.name,
      conclusion: row.conclusion,
      durationMs: Number(row.durationMs),
      firstFailingStep: Number(row.firstFailingStep) > 0 ? Number(row.firstFailingStep) : undefined,
      startMs: Number(row.startMs),
      queuedMs: jobQueuedMs(row.queuedMs),
    })) satisfies Job[];
  });

/**
 * The workflow's earlier runs this run is compared with, and each job's
 * results in them. They come from the repository's default branch: on it that
 * is the run's own history, and on a pull request branch it tells whether the
 * default branch fails the same way. Null when the run doesn't record its
 * repository's default branch (runs collected before it was). Earlier
 * attempts of the same run count as earlier runs.
 */
export const getRunHistory = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(z.string())
  .handler(async ({ data: traceId, context: { clickhouse } }) => {
    const [run] = await clickhouse.query<RunRootRow>(
      `${TRACE_WINDOW}
${runRootsSql(["TraceId = {traceId:String}", IN_TRACE_WINDOW])}`,
      {
        traceId,
      },
    );
    if (!run?.defaultBranch) return null;
    const branch = run.defaultBranch;

    const sameWorkflow = [
      resourceAttributeEquals("vcs.repository.name", "repo"),
      // Other attempts of this run are the same commit, not earlier runs.
      "toString(ResourceAttributes.`cicd.pipeline.run.id`) != {runId:String}",
      resourceAttributeEquals("cicd.pipeline.name", "workflowName"),
      "Timestamp < fromUnixTimestamp64Milli({startMs:Int64})",
      "Timestamp >= fromUnixTimestamp64Milli({startMs:Int64}) - INTERVAL 30 DAY",
    ];
    const params = {
      repo: run.repo,
      workflowName: run.workflowName,
      runId: run.runId,
      startMs: Number(run.startedAtMs),
    };

    const runRows = await clickhouse.query<RunRootRow>(
      `SELECT * FROM (${runRootsSql([...sameWorkflow, resourceAttributeEquals("vcs.ref.head.name", "branch")])})
        ORDER BY startedAtMs DESC
        LIMIT {limit:UInt32}`,
      { ...params, branch, limit: HISTORY_RUNS },
    );
    const runs = runRows.map(toRunSummary);
    if (runs.length === 0) return { branch, runs, jobs: {} } satisfies RunHistory;

    const jobRows = await clickhouse.query<JobRunRow>(
      jobRunsSql([
        "TraceId IN {traceIds:Array(String)}",
        "Timestamp >= fromUnixTimestamp64Milli({startMs:Int64}) - INTERVAL 30 DAY",
      ]),
      { ...params, traceIds: runs.map((r) => r.traceId) },
    );

    const steps = await failingSteps(
      clickhouse,
      jobRows.filter((row) => row.conclusion === "failure"),
      toClickHouseDateTime(new Date(params.startMs - 30 * 86_400_000)),
    );

    // Newest first, in the order of the runs.
    const order = new Map(runs.map((r, i) => [r.traceId, i]));
    jobRows.sort((a, b) => (order.get(a.traceId) ?? 0) - (order.get(b.traceId) ?? 0));
    const jobs: RunHistory["jobs"] = {};
    for (const row of jobRows) {
      (jobs[row.name] ??= []).push({
        traceId: row.traceId,
        conclusion: row.conclusion,
        durationMs: Number(row.durationMs),
        queuedMs: jobQueuedMs(row.queuedMs),
        failingStep: steps.get(`${row.traceId}/${row.jobId}`)?.name,
      });
    }
    return { branch, runs, jobs } satisfies RunHistory;
  });

export const getAllJobsSteps = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(z.object({ traceId: z.string(), jobIds: z.array(z.string()) }))
  .handler(async ({ data: { traceId, jobIds }, context: { clickhouse } }) => {
    if (jobIds.length === 0) {
      return {};
    }

    const result: Record<string, Step[]> = {};
    const sql = `
      ${TRACE_WINDOW}
      SELECT
        toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) as jobId,
        SpanName as name,
        ${STEP_NUMBER} as stepNumber,
        StatusMessage as conclusion,
        Duration / 1000000 as durationMs,
        toUnixTimestamp64Milli(Timestamp) as startTime,
        toUnixTimestamp64Milli(Timestamp) + intDiv(Duration, 1000000) as endTime
      FROM traces
      WHERE TraceId = {traceId:String}
        AND ${IN_TRACE_WINDOW}
        AND toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) IN {jobIds:Array(String)}
        AND ${STEP_NUMBER} != ''
      ORDER BY jobId, toUInt32OrZero(stepNumber)
      -- A redelivered webhook writes the same step span again.
      LIMIT 1 BY TraceId, SpanId
    `;
    const rows = await clickhouse.query<{
      jobId: string;
      name: string;
      stepNumber: string;
      conclusion: string;
      durationMs: string;
      startTime: string;
      endTime: string;
    }>(sql, { traceId, jobIds });

    for (const row of rows) {
      if (!result[row.jobId]) {
        result[row.jobId] = [];
      }
      result[row.jobId].push({
        stepNumber: row.stepNumber,
        name: row.name,
        conclusion: row.conclusion,
        durationMs: Number(row.durationMs),
        startTime: Number(row.startTime),
        endTime: Number(row.endTime),
      });
    }

    return result;
  });

export const getStepLogs = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(
    z.object({
      traceId: z.string(),
      jobName: z.string().min(1).optional(),
      jobId: z.string().min(1).optional(),
      stepNumber: z.string(),
      tail: z.number().int().min(1).max(MAX_LOG_PAGE_SIZE).optional(),
      limit: z.number().int().min(1).max(MAX_LOG_PAGE_SIZE).optional(),
      offset: z.number().int().min(0).optional(),
      egrep: z.string().min(1).optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    let jobFilter: StepLogsJobFilter;
    if (data.jobId !== undefined) {
      jobFilter = { jobId: data.jobId };
    } else if (data.jobName !== undefined) {
      jobFilter = { jobName: data.jobName };
    } else {
      throw new Error("Provide either jobName or jobId.");
    }

    const stepFilter = { traceId: data.traceId, ...jobFilter, stepNumber: data.stepNumber };
    const tail = data.tail !== undefined || (data.limit === undefined && data.offset === undefined);
    const maxLines = (tail ? data.tail : data.limit) ?? DEFAULT_LOG_PAGE_SIZE;
    // The count and the page read the same lines, so they run together.
    const [totalCount, logs] = await Promise.all([
      countStepLogs(context.clickhouse, { ...stepFilter, egrep: data.egrep }),
      getRawStepLogs(context.clickhouse, {
        ...stepFilter,
        maxLines,
        offsetLines: tail ? data.offset : (data.offset ?? 0),
        useTail: tail,
        egrep: data.egrep,
      }),
    ]);
    const offset = tail ? Math.max(0, totalCount - maxLines) : (data.offset ?? 0);
    return { logs, totalCount, offset };
  });

export const getRunSpans = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(z.string())
  .handler(async ({ data: traceId, context: { clickhouse } }) => {
    const sql = `
			${TRACE_WINDOW}
			SELECT
				SpanId as spanId,
				ParentSpanId as parentSpanId,
				SpanName as name,
				if(lowerUTF8(StatusMessage) = 'skip', toUInt64(0), intDiv(Duration, 1000000)) as duration,
				StatusMessage as conclusion,
				toString(ResourceAttributes.\`cicd.pipeline.task.name\`) as jobName
			FROM traces
			WHERE TraceId = {traceId:String}
				AND ${IN_TRACE_WINDOW}
			ORDER BY Timestamp ASC
		`;

    const result = await clickhouse.query<{
      spanId: string;
      parentSpanId: string;
      name: string;
      duration: string;
      conclusion: string;
      jobName: string;
    }>(sql, { traceId });

    return result.map((row) => ({
      spanId: row.spanId,
      parentSpanId: row.parentSpanId,
      name: row.name,
      duration: Number(row.duration),
      conclusion: row.conclusion || "",
      jobName: row.jobName || undefined,
    })) satisfies Span[];
  });
