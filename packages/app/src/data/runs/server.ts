import { z } from "zod";
import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import { normalizeTimestampToUtc } from "#app/lib/formatting.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import {
  IN_TRACE_WINDOW,
  RUN_ROOT_COLUMNS,
  RUN_ROOT_SPAN_CONDITION,
  type RunRootRow,
  runStartedAt,
  TRACE_WINDOW,
} from "../run-query-helpers";
import type { Job, LogEntry, Run, Span, Step } from "./schemas";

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
       SELECT ${RUN_ROOT_COLUMNS}
       FROM traces
       WHERE TraceId = {traceId:String}
         AND ${IN_TRACE_WINDOW}
         AND ${RUN_ROOT_SPAN_CONDITION}
       LIMIT 1`,
      { traceId },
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
      duration: string;
      firstFailingStep: string;
    }>(
      `${TRACE_WINDOW}
        SELECT
          toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) as jobId,
          anyLast(toString(ResourceAttributes.\`cicd.pipeline.task.name\`)) as name,
          anyLast(toString(ResourceAttributes.\`cicd.pipeline.task.run.result\`)) as conclusion,
          max(Duration) / 1000000 as duration,
          minIf(
            toUInt32OrZero(toString(SpanAttributes.\`everr.github.workflow_job_step.number\`)),
            toString(SpanAttributes.\`everr.github.workflow_job_step.number\`) != ''
              AND lowerUTF8(StatusMessage) IN ('failure', 'failed')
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
      duration: Number(row.duration),
      firstFailingStep: Number(row.firstFailingStep) > 0 ? Number(row.firstFailingStep) : undefined,
    })) satisfies Job[];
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
      SELECT
        toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) as jobId,
        SpanName as name,
        toString(SpanAttributes.\`everr.github.workflow_job_step.number\`) as stepNumber,
        StatusMessage as conclusion,
        Duration / 1000000 as duration,
        toUnixTimestamp64Milli(Timestamp) as startTime,
        toUnixTimestamp64Milli(Timestamp) + intDiv(Duration, 1000000) as endTime
      FROM traces
      WHERE TraceId = {traceId:String}
        AND toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) IN {jobIds:Array(String)}
        AND toString(SpanAttributes.\`everr.github.workflow_job_step.number\`) != ''
      ORDER BY jobId, toUInt32OrZero(stepNumber)
    `;
    const rows = await clickhouse.query<{
      jobId: string;
      name: string;
      stepNumber: string;
      conclusion: string;
      duration: string;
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
        duration: Number(row.duration),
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

    const totalCount = await countStepLogs(context.clickhouse, {
      traceId: data.traceId,
      ...jobFilter,
      stepNumber: data.stepNumber,
      egrep: data.egrep,
    });

    if (data.tail !== undefined || (data.limit === undefined && data.offset === undefined)) {
      const maxLines = data.tail ?? DEFAULT_LOG_PAGE_SIZE;
      const logs = await getRawStepLogs(context.clickhouse, {
        traceId: data.traceId,
        ...jobFilter,
        stepNumber: data.stepNumber,
        maxLines,
        offsetLines: data.offset,
        useTail: true,
        egrep: data.egrep,
      });
      const startOffset = Math.max(0, totalCount - maxLines);
      return { logs, totalCount, offset: startOffset };
    }

    const offset = data.offset ?? 0;
    const logs = await getRawStepLogs(context.clickhouse, {
      traceId: data.traceId,
      ...jobFilter,
      stepNumber: data.stepNumber,
      maxLines: data.limit ?? DEFAULT_LOG_PAGE_SIZE,
      offsetLines: offset,
      egrep: data.egrep,
    });
    return { logs, totalCount, offset };
  });

export const getRunSpans = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(z.string())
  .handler(async ({ data: traceId, context: { clickhouse } }) => {
    const sql = `
			SELECT
				SpanId as spanId,
				ParentSpanId as parentSpanId,
				SpanName as name,
				toUnixTimestamp64Milli(Timestamp) as startTime,
				toUnixTimestamp64Milli(Timestamp) + if(lowerUTF8(StatusMessage) = 'skip', toUInt64(0), intDiv(Duration, 1000000)) as endTime,
				if(lowerUTF8(StatusMessage) = 'skip', toUInt64(0), intDiv(Duration, 1000000)) as duration,
				StatusMessage as conclusion,
				toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) as jobId,
				toString(ResourceAttributes.\`cicd.pipeline.task.name\`) as jobName,
				toString(SpanAttributes.\`everr.github.workflow_job_step.number\`) as stepNumber,
				toString(ResourceAttributes.\`everr.github.workflow_job.created_at\`) as createdAt,
				toString(ResourceAttributes.\`everr.github.workflow_job.started_at\`) as startedAt,
				toString(ResourceAttributes.\`vcs.ref.head.name\`) as headBranch,
				toString(ResourceAttributes.\`vcs.ref.head.revision\`) as headSha,
				toString(ResourceAttributes.\`cicd.worker.name\`) as runnerName,
				toString(ResourceAttributes.\`cicd.pipeline.worker.labels\`) as labels,
				toString(ResourceAttributes.\`cicd.pipeline.task.run.sender.login\`) as sender,
				toString(ResourceAttributes.\`everr.github.workflow_job.run_attempt\`) as runAttempt,
				toString(ResourceAttributes.\`cicd.pipeline.task.run.url.full\`) as htmlUrl
			FROM traces
			WHERE TraceId = {traceId:String}
			ORDER BY startTime ASC
		`;

    const result = await clickhouse.query<{
      spanId: string;
      parentSpanId: string;
      name: string;
      startTime: string;
      endTime: string;
      duration: string;
      conclusion: string;
      jobId: string;
      jobName: string;
      stepNumber: string;
      createdAt: string;
      startedAt: string;
      headBranch: string;
      headSha: string;
      runnerName: string;
      labels: string;
      sender: string;
      runAttempt: string;
      htmlUrl: string;
    }>(sql, { traceId });

    return result.map((row) => {
      // Calculate queue time from created_at and started_at (ISO timestamps)
      let queueTime: number | undefined;
      if (row.createdAt && row.startedAt && !row.stepNumber) {
        const created = new Date(row.createdAt).getTime();
        const started = new Date(row.startedAt).getTime();
        if (!Number.isNaN(created) && !Number.isNaN(started)) {
          queueTime = started - created;
        }
      }

      // Only include job-specific attributes for job spans (not steps)
      const isJobSpan = !row.stepNumber;

      return {
        spanId: row.spanId,
        parentSpanId: row.parentSpanId,
        name: row.name,
        startTime: Number(row.startTime),
        endTime: Number(row.endTime),
        duration: Number(row.duration),
        conclusion: row.conclusion || "",
        jobId: row.jobId || undefined,
        jobName: row.jobName || undefined,
        stepNumber: row.stepNumber || undefined,
        queueTime,
        // Job-specific attributes (only for job spans)
        headBranch: isJobSpan && row.headBranch ? row.headBranch : undefined,
        headSha: isJobSpan && row.headSha ? row.headSha : undefined,
        runnerName: isJobSpan && row.runnerName ? row.runnerName : undefined,
        labels: isJobSpan && row.labels ? row.labels : undefined,
        sender: isJobSpan && row.sender ? row.sender : undefined,
        runAttempt: isJobSpan && row.runAttempt ? Number(row.runAttempt) : undefined,
        htmlUrl: isJobSpan && row.htmlUrl ? row.htmlUrl : undefined,
      };
    }) satisfies Span[];
  });
