import { parseExactTimeRange } from "@everr/ui/lib/time-range";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import {
  type RunRootRow,
  resourceAttribute,
  runStartedAt,
  runRootsSql,
  RAN,
  STEP_NUMBER,
} from "../run-query-helpers";
import {
  type ActiveBranch,
  RepoDetailInputSchema,
  type RepoDurationPoint,
  type RepoRecentRun,
  type RepoStats,
  type RepoSuccessRatePoint,
  type TopFailingJob,
} from "./schemas";

// This repository's finished runs in the range, one row per run.
const REPO_RUNS = runRootsSql([
  "Timestamp >= {fromTime:String}",
  "Timestamp <= {toTime:String}",
  `${resourceAttribute("vcs.repository.name")} = {repo:String}`,
]);

export const getRepoStats = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RepoDetailInputSchema)
  .handler(async ({ data: { timeRange, repo }, context: { clickhouse } }) => {
    const { fromISO, toISO } = parseExactTimeRange(timeRange);

    // A skipped run never ran, so it has no duration to average.
    const sql = `
			SELECT
				count() as totalRuns,
				round(countIf(conclusion = 'success') * 100.0 / nullIf(count(), 0), 1) as successRate,
				avgIf(durationMs, ${RAN}) as avgDuration
			FROM (${REPO_RUNS})
		`;

    const result = await clickhouse.query<{
      totalRuns: string;
      successRate: string | null;
      avgDuration: string | null;
    }>(sql, { repo, fromTime: fromISO, toTime: toISO });

    return {
      totalRuns: Number(result[0]?.totalRuns ?? 0),
      successRate: Number(result[0]?.successRate) || 0,
      avgDuration: Number(result[0]?.avgDuration) || 0,
    } satisfies RepoStats;
  });

export const getRepoSuccessRateTrend = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RepoDetailInputSchema)
  .handler(async ({ data: { timeRange, repo }, context: { clickhouse } }) => {
    const { fromISO, toISO } = parseExactTimeRange(timeRange);

    const sql = `
			SELECT
				toDate(startedAt) as date,
				round(countIf(conclusion = 'success') * 100.0 / nullIf(count(), 0), 1) as successRate,
				count() as totalRuns,
				countIf(conclusion = 'success') as successCount,
				countIf(conclusion = 'failure') as failureCount
			FROM (${REPO_RUNS})
			GROUP BY date
			ORDER BY date ASC WITH FILL FROM toDate({fromTime:String}) TO toDate({toTime:String}) + 1
		`;

    const result = await clickhouse.query<{
      date: string;
      successRate: string;
      totalRuns: string;
      successCount: string;
      failureCount: string;
    }>(sql, { repo, fromTime: fromISO, toTime: toISO });

    return result.map((row) => ({
      date: row.date,
      successRate: Number(row.successRate) || 0,
      totalRuns: Number(row.totalRuns),
      successCount: Number(row.successCount),
      failureCount: Number(row.failureCount),
    })) satisfies RepoSuccessRatePoint[];
  });

export const getRepoDurationTrend = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RepoDetailInputSchema)
  .handler(async ({ data: { timeRange, repo }, context: { clickhouse } }) => {
    const { fromISO, toISO } = parseExactTimeRange(timeRange);

    // Run wall-clock time, from start to finish. Skipped runs never ran.
    const sql = `
			SELECT
				toDate(startedAt) as date,
				quantileIf(0.5)(durationMs, ${RAN}) as p50Duration,
				quantileIf(0.95)(durationMs, ${RAN}) as p95Duration
			FROM (${REPO_RUNS})
			GROUP BY date
			ORDER BY date ASC WITH FILL FROM toDate({fromTime:String}) TO toDate({toTime:String}) + 1
		`;

    const result = await clickhouse.query<{
      date: string;
      p50Duration: string | null;
      p95Duration: string | null;
    }>(sql, { repo, fromTime: fromISO, toTime: toISO });

    return result.map((row) => ({
      date: row.date,
      p50Duration: Number(row.p50Duration) || 0,
      p95Duration: Number(row.p95Duration) || 0,
    })) satisfies RepoDurationPoint[];
  });

export const getRepoRecentRuns = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RepoDetailInputSchema)
  .handler(async ({ data: { timeRange, repo }, context: { clickhouse } }) => {
    const { fromISO, toISO } = parseExactTimeRange(timeRange);

    const result = await clickhouse.query<RunRootRow>(
      `SELECT * FROM (${REPO_RUNS}) ORDER BY startedAt DESC, traceId LIMIT 20`,
      { repo, fromTime: fromISO, toTime: toISO },
    );

    return result.map((row) => ({
      traceId: row.traceId,
      runId: row.runId,
      workflowName: row.workflowName || "Workflow",
      branch: row.branch,
      conclusion: row.conclusion,
      timestamp: runStartedAt(row),
      sender: row.sender,
    })) satisfies RepoRecentRun[];
  });

export const getTopFailingJobs = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RepoDetailInputSchema)
  .handler(async ({ data: { timeRange, repo }, context: { clickhouse } }) => {
    const { fromISO, toISO } = parseExactTimeRange(timeRange);

    const sql = `
			SELECT
				toString(ResourceAttributes.\`cicd.pipeline.task.name\`) as jobName,
				anyLast(toString(ResourceAttributes.\`cicd.pipeline.name\`)) as workflowName,
				count(*) as totalRuns,
				countIf(toString(ResourceAttributes.\`cicd.pipeline.task.run.result\`) = 'failure') as failureCount,
				round(
					countIf(toString(ResourceAttributes.\`cicd.pipeline.task.run.result\`) = 'failure') * 100.0
					/ nullIf(count(*), 0),
					1
				) as failureRate
			FROM traces
			WHERE Timestamp >= {fromTime:String} AND Timestamp <= {toTime:String}
				AND toString(ResourceAttributes.\`vcs.repository.name\`) = {repo:String}
				AND toString(ResourceAttributes.\`cicd.pipeline.task.name\`) != ''
				AND ${STEP_NUMBER} = ''
			GROUP BY jobName
			HAVING failureCount > 0
			ORDER BY failureCount DESC
			LIMIT 10
		`;

    const result = await clickhouse.query<{
      jobName: string;
      workflowName: string;
      totalRuns: string;
      failureCount: string;
      failureRate: string;
    }>(sql, { repo, fromTime: fromISO, toTime: toISO });

    return result.map((row) => ({
      jobName: row.jobName,
      workflowName: row.workflowName,
      totalRuns: Number(row.totalRuns),
      failureCount: Number(row.failureCount),
      failureRate: Number(row.failureRate) || 0,
    })) satisfies TopFailingJob[];
  });

export const getActiveBranches = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RepoDetailInputSchema)
  .handler(async ({ data: { timeRange, repo }, context: { clickhouse } }) => {
    const { fromISO, toISO } = parseExactTimeRange(timeRange);

    const sql = `
			SELECT
				branch,
				argMax(conclusion, startedAt) as latestConclusion,
				argMax(traceId, startedAt) as latestTraceId,
				argMax(runId, startedAt) as latestRunId,
				max(startedAt) as latestStartedAt,
				count() as totalRuns,
				round(countIf(conclusion = 'success') * 100.0 / nullIf(count(), 0), 1) as successRate
			FROM (${REPO_RUNS})
			GROUP BY branch
			ORDER BY latestStartedAt DESC
			LIMIT 20
		`;

    const result = await clickhouse.query<{
      branch: string;
      latestConclusion: string;
      latestTraceId: string;
      latestRunId: string;
      latestStartedAt: string;
      totalRuns: string;
      successRate: string;
    }>(sql, { repo, fromTime: fromISO, toTime: toISO });

    return result.map((row) => ({
      branch: row.branch,
      latestConclusion: row.latestConclusion,
      latestTraceId: row.latestTraceId,
      latestRunId: row.latestRunId,
      latestTimestamp: row.latestStartedAt,
      totalRuns: Number(row.totalRuns),
      successRate: Number(row.successRate) || 0,
    })) satisfies ActiveBranch[];
  });
