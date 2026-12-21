import { runnerRateSql } from "#app/lib/runner-pricing.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import { CiScopeSchema, type CiScope, scopeConditions, scopeParams } from "../ci-scope";
import {
  CI_SPAN_CONDITION,
  jobRunsSql,
  resourceAttribute,
  runRootsSql,
  FINISHED,
  RAN,
  STEP_NUMBER,
} from "../run-query-helpers";
import {
  type CiOverview,
  type CiStatKey,
  type CiStats,
  type CiStatsPage,
  CiTableInputSchema,
} from "./schemas";

/** How many default-branch results a workflow row shows. */
const RECENT_RESULTS = 12;

/** How many points a trend has across the range. */
const TREND_BUCKETS = 14;

/** What a row of numbers counts: workflow runs, job runs or step runs. */
type Level = "run" | "job" | "step";

/** Numbers of runs: how many, how many passed on the default branch, how long they took. */
const RUN_STATS = {
  runs: "count()",
  defaultPassed: "countIf(onDefault AND conclusion = 'success')",
  defaultFinished: `countIf(onDefault AND ${FINISHED})`,
  // Exact, interpolated between the two nearest runs; `quantile` samples
  // past 8192 values and would move between refreshes.
  p95DurationMs: `round(quantileExactInclusiveIf(0.95)(durationMs, ${RAN}))`,
  ran: `countIf(${RAN})`,
  reruns: "countIf(toUInt32(runAttempt) > 1)",
};

/**
 * Numbers of runner time: all of it; what the runners with a known price
 * cost, and the time on runners without one; and the time of jobs that failed
 * or were cancelled. A runner bills each job rounded up to a whole minute, as
 * GitHub bills it; a step is billed its own time, unrounded.
 */
const jobSums = (level: Level) => ({
  runnerMs: `sumIf(durationMs, ${RAN})`,
  cost: `sumIf(${level === "step" ? "durationMs / 60000" : "ceil(durationMs / 60000)"} * ifNull(${runnerRateSql("labels")}, 0), ${RAN})`,
  unpricedMs: `sumIf(durationMs, ${RAN} AND ${runnerRateSql("labels")} IS NULL)`,
  failedMs: "sumIf(durationMs, conclusion IN ('failure', 'cancellation'))",
});

const select = (columns: Record<string, string>) =>
  Object.entries(columns)
    .map(([name, sql]) => `${sql} AS ${name}`)
    .join(",\n    ");

type StatsSql = {
  runs: string;
  defaultPassed: string;
  defaultFinished: string;
  p95DurationMs: string | null;
  ran: string;
  reruns: string;
  runnerMs: string;
  cost: string;
  unpricedMs: string;
  failedMs: string;
};

function toStats(row: StatsSql): CiStats {
  const finished = Number(row.defaultFinished);
  const runs = Number(row.runs);
  const runnerMs = Number(row.runnerMs);
  const unpricedMs = Number(row.unpricedMs);
  return {
    runs,
    rerunRate: runs > 0 ? Math.round((Number(row.reruns) * 1000) / runs) / 10 : null,
    successRate:
      finished > 0 ? Math.round((Number(row.defaultPassed) * 1000) / finished) / 10 : null,
    p95DurationMs: Number(row.ran) > 0 ? Math.round(Number(row.p95DurationMs) || 0) : null,
    runnerMinutes: Math.round(runnerMs / 60_000),
    // To a hundredth of a cent: a step can cost less than a cent. Unknown
    // when no runner time has a known price.
    estimatedCost:
      runnerMs > 0 && unpricedMs >= runnerMs
        ? null
        : Math.round(Number(row.cost) * 10_000) / 10_000,
    // Up, so a few seconds left out still show.
    unpricedMinutes: Math.ceil(unpricedMs / 60_000),
    failedMinutes: Math.round(Number(row.failedMs) / 60_000),
  };
}

/**
 * Every step run of the jobs that match `conditions`, one row each. A step
 * that runs an action pinned to a commit is named without the commit, so
 * bumping the pin keeps it one step.
 */
function stepRunsSql(conditions: string[]) {
  return `SELECT
      TraceId AS traceId,
      replaceRegexpAll(SpanName, '@[0-9a-f]{40}', '') AS name,
      toUInt32OrZero(${STEP_NUMBER}) AS number,
      lowerUTF8(StatusMessage) AS conclusion,
      ${resourceAttribute("vcs.ref.head.name")} AS branch,
      ${resourceAttribute("everr.github.repository.default_branch")} AS defaultBranch,
      ${resourceAttribute("vcs.repository.name")} AS repo,
      ${resourceAttribute("cicd.pipeline.name")} AS workflowName,
      toUInt32OrZero(${resourceAttribute("everr.github.workflow_job.run_attempt")}) AS runAttempt,
      ${resourceAttribute("cicd.pipeline.worker.labels")} AS labels,
      toUnixTimestamp64Milli(Timestamp) AS startMs,
      intDiv(Duration, 1000000) AS durationMs
    FROM traces
    WHERE ${[CI_SPAN_CONDITION, `${STEP_NUMBER} != ''`, ...conditions].join("\n      AND ")}
    LIMIT 1 BY TraceId, SpanId`;
}

/**
 * The runs and job runs a scope's numbers come from, from the start of the
 * previous period to the end of the range, each marked with its period
 * (`current`) and trend bucket (-1 for the previous period). At the job and
 * step levels a job run or step run is itself the run, so `runs` reads the
 * same rows as `jobs`.
 */
function statsSources(scope: CiScope, level: Level) {
  const params = scopeParams(scope);
  const bucketMs = Math.max(1, Math.ceil((params.toMs - params.fromMs) / TREND_BUCKETS));
  const bucket = (start: string) =>
    `if(${start} < {fromMs:Int64}, -1, least(intDiv(toInt64(${start}) - {fromMs:Int64}, {bucketMs:Int64}), ${TREND_BUCKETS - 1}))`;
  const conditions = scopeConditions(scope, { jobs: true, previous: true });
  const units = level === "step" ? stepRunsSql(conditions) : jobRunsSql(conditions);
  const jobs = `SELECT *, startMs AS startedAtMs, defaultBranch != '' AND branch = defaultBranch AS onDefault,
        startMs >= {fromMs:Int64} AS current, ${bucket("startMs")} AS bucket
      FROM (${units})`;
  const runs =
    level === "run"
      ? `SELECT *, defaultBranch != '' AND branch = defaultBranch AS onDefault,
          startedAtMs >= {fromMs:Int64} AS current, ${bucket("startedAtMs")} AS bucket
        FROM (${runRootsSql(scopeConditions(scope, { previous: true }))})`
      : jobs;
  return { params: { ...params, bucketMs }, runs, jobs };
}

type Sources = { runs: string; jobs: string };

/**
 * The numbers of `sources` grouped by the `keys` columns, in one pass over
 * each source: at the run level, runs joined with their job runs' runner time;
 * below it, the job or step runs alone.
 */
function groupedStats({ runs, jobs }: Sources, level: Level, keys: string[], extra = "") {
  const by = keys.join(", ");
  const runColumns = select(RUN_STATS);
  const jobColumns = select(jobSums(level));
  return level === "run"
    ? `SELECT * FROM (
          SELECT ${by}, ${runColumns}${extra} FROM (${runs}) GROUP BY ${by}
        ) AS groupRuns
        LEFT JOIN (
          SELECT ${by}, ${jobColumns} FROM (${jobs}) GROUP BY ${by}
        ) AS groupJobs USING (${by})`
    : `SELECT ${by}, ${runColumns}, ${jobColumns}${extra} FROM (${runs}) GROUP BY ${by}`;
}

/** Each source with a column added, or rows repeated, by `wrap`. */
const wrapSources = ({ runs, jobs }: Sources, wrap: (source: string) => string): Sources => ({
  runs: wrap(runs),
  jobs: runs === jobs ? wrap(runs) : wrap(jobs),
});

/**
 * A scope's numbers (all CI, a repository, a workflow or a job) over the
 * range, against the period before it, with the range's trend.
 */
export const getCiOverview = createAuthenticatedServerFn({ method: "GET" })
  .validator(CiScopeSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const level: Level = data.jobName ? "job" : "run";
    const { params, ...sources } = statsSources(data, level);
    // Each run counts in its trend bucket (-1 for the period before) and once
    // more in its period's total: 99 for the range, -2 for the one before.
    const slotted = wrapSources(
      sources,
      (source) =>
        `SELECT *, slot FROM (${source}) ARRAY JOIN [bucket, if(current, 99, -2)] AS slot`,
    );
    const rows = await clickhouse.query<StatsSql & { slot: string }>(
      groupedStats(slotted, level, ["slot"]),
      params,
    );
    const bySlot = new Map(rows.map((row) => [Number(row.slot), toStats(row)]));
    const buckets = Array.from({ length: TREND_BUCKETS }, (_, i) => bySlot.get(i) ?? null);
    const trend = {
      successRate: buckets.map((b) => b?.successRate ?? null),
      p95DurationMs: buckets.map((b) => b?.p95DurationMs ?? null),
      rerunRate: buckets.map((b) => b?.rerunRate ?? null),
      runnerMinutes: buckets.map((b) => b?.runnerMinutes ?? 0),
      estimatedCost: buckets.map((b) => b?.estimatedCost ?? null),
      failedMinutes: buckets.map((b) => b?.failedMinutes ?? 0),
    };
    return {
      current: bySlot.get(99) ?? toStats(EMPTY_STATS),
      previous: bySlot.get(-2) ?? null,
      trend,
    } satisfies CiOverview;
  });

const EMPTY_STATS: StatsSql = {
  runs: "0",
  defaultPassed: "0",
  defaultFinished: "0",
  p95DurationMs: null,
  ran: "0",
  reruns: "0",
  runnerMs: "0",
  cost: "0",
  unpricedMs: "0",
  failedMs: "0",
};

type Period = "cur" | "prev";
type PeriodRow = { [K in keyof StatsSql as `${Period}_${K}`]: StatsSql[K] };

/** One period's numbers of a ranked row. */
const periodStats = (row: PeriodRow, p: Period): StatsSql => ({
  runs: row[`${p}_runs`],
  defaultPassed: row[`${p}_defaultPassed`],
  defaultFinished: row[`${p}_defaultFinished`],
  p95DurationMs: row[`${p}_p95DurationMs`],
  ran: row[`${p}_ran`],
  reruns: row[`${p}_reruns`],
  runnerMs: row[`${p}_runnerMs`],
  cost: row[`${p}_cost`],
  unpricedMs: row[`${p}_unpricedMs`],
  failedMs: row[`${p}_failedMs`],
});

const STATS_COLUMNS = Object.keys(EMPTY_STATS);

/**
 * Worst first by `sort`: lowest success rate, else most of the number, from
 * the exact numbers rather than the rounded ones shown. Missing numbers go
 * last. Unsorted, most runner time first.
 */
function rankBy(sort: CiStatKey | undefined) {
  switch (sort) {
    case undefined:
      return "cur_runnerMs DESC, cur_runs DESC";
    case "successRate":
      return "if(cur_defaultFinished > 0, cur_defaultPassed / cur_defaultFinished, NULL) ASC NULLS LAST";
    case "rerunRate":
      return "cur_reruns / cur_runs DESC";
    case "runnerMinutes":
      return "cur_runnerMs DESC";
    case "estimatedCost":
      return "if(cur_runnerMs > 0 AND cur_unpricedMs >= cur_runnerMs, NULL, cur_cost) DESC NULLS LAST";
    case "failedMinutes":
      return "cur_failedMs DESC";
    case "runs":
    case "p95DurationMs":
      return `cur_${sort} DESC`;
  }
}

/**
 * The level under a scope, one row each: the workflows of all CI, the jobs of
 * a workflow, or the steps of a job. Each with its numbers for the range and
 * the period before it, and its latest default-branch results. ClickHouse
 * ranks them by `sort` (ties by name, so each page continues the one before)
 * and sends `limit` of them from `offset`, with how many there are and how
 * many repositories they come from. A row skipped every time in the range is
 * left out.
 */
export const getCiStats = createAuthenticatedServerFn({ method: "GET" })
  .validator(CiTableInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const level: Level = data.jobName ? "step" : data.workflowName ? "job" : "run";
    const { params, ...sources } = statsSources(data, level);
    const named = wrapSources(
      sources,
      (source) =>
        `SELECT *, ${level === "run" ? "workflowName" : "name"} AS rowName FROM (${source})`,
    );
    const grouped = groupedStats(
      named,
      level,
      ["repo", "workflowName", "rowName", "current"],
      `,
          arrayMap(x -> x.2, arraySort(x -> x.1,
            groupArrayIf((startedAtMs, conclusion), onDefault AND ${FINISHED})
          )) AS recent`,
    );
    const period = (p: Period, when: string) =>
      STATS_COLUMNS.map((column) => `anyIf(${column}, ${when}) AS ${p}_${column}`).join(",\n");
    const rows = await clickhouse.query<
      PeriodRow & {
        repo: string;
        workflowName: string;
        rowName: string;
        recent: string[];
        hasPrevious: string;
        total: string;
        repos: string;
      }
    >(
      `SELECT repo, workflowName, rowName,
          ${period("cur", "current")},
          ${period("prev", "NOT current")},
          anyIf(groupedRecent, current) AS recent,
          countIf(NOT current) > 0 AS hasPrevious,
          count() OVER () AS total,
          uniqExact(repo) OVER () AS repos
        FROM (SELECT *, recent AS groupedRecent FROM (${grouped}))
        GROUP BY repo, workflowName, rowName
        HAVING countIf(current) > 0 AND cur_ran > 0
        ORDER BY ${rankBy(data.sort)}, repo, workflowName, rowName
        LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
      { ...params, limit: data.limit, offset: data.offset },
    );
    return {
      rows: rows.map((row) => ({
        repo: row.repo,
        workflowName: row.workflowName,
        name: row.rowName,
        current: toStats(periodStats(row, "cur")),
        previous: Number(row.hasPrevious) ? toStats(periodStats(row, "prev")) : null,
        recent: row.recent.slice(-RECENT_RESULTS),
      })),
      total: Number(rows[0]?.total ?? 0),
      repos: Number(rows[0]?.repos ?? 0),
    } satisfies CiStatsPage;
  });
