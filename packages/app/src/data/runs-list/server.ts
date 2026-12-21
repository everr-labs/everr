import { bucketSeconds, bucketStartMs } from "@everr/ui/lib/bucket";
import { parseExactTimeRange } from "@everr/ui/lib/time-range";
import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import {
  type RunRootRow,
  resourceAttribute,
  runStartedAt,
  runRootsSql,
} from "../run-query-helpers";
import type { RunHistogramBucket, RunsHistogramInput } from "./schemas";
import { RunsHistogramInputSchema, SearchRunsInputSchema } from "./schemas";

type RunsFilter = Omit<RunsHistogramInput, "histogramBuckets" | "utcOffsetMinutes">;

const REPO = resourceAttribute("vcs.repository.name");
const BRANCH = resourceAttribute("vcs.ref.head.name");
const WORKFLOW_NAME = resourceAttribute("cicd.pipeline.name");
const CONCLUSION = resourceAttribute("cicd.pipeline.result");
const RUN_ID = resourceAttribute("cicd.pipeline.run.id");

/**
 * The finished runs matching the filters, one row per run, as a subquery for
 * the volume histogram. Runs are placed in time by when they started.
 */
function filteredRunsSubquery(data: RunsFilter) {
  const { fromDate, toDate, fromISO, toISO } = parseExactTimeRange(data.timeRange);
  const clauses = ["Timestamp >= {fromTime:String}", "Timestamp <= {toTime:String}"];
  const params: Record<string, unknown> = { fromTime: fromISO, toTime: toISO };

  if (data.repos?.length) {
    clauses.push(`${REPO} IN {repos:Array(String)}`);
    params.repos = data.repos;
  }
  if (data.branches?.length) {
    clauses.push(`${BRANCH} IN {branches:Array(String)}`);
    params.branches = data.branches;
  }
  if (data.workflowNames?.length) {
    clauses.push(`${WORKFLOW_NAME} IN {workflowNames:Array(String)}`);
    params.workflowNames = data.workflowNames;
  }
  if (data.conclusions?.length) {
    clauses.push(`${CONCLUSION} IN {conclusions:Array(String)}`);
    params.conclusions = data.conclusions;
  }
  if (data.runId) {
    clauses.push(`${RUN_ID} = {runId:String}`);
    params.runId = data.runId;
  }

  const sql = runRootsSql(clauses);

  return { sql, params, fromDate, toDate };
}

type RunHistogramRowRaw = {
  bucketEpoch: string | number;
  total: string | number;
  success: string | number;
  failure: string | number;
  cancellation: string | number;
  other: string | number;
};

export const getRunsHistogram = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RunsHistogramInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const runs = filteredRunsSubquery(data);
    return resultHistogram(clickhouse, {
      ...runs,
      histogramBuckets: data.histogramBuckets,
      utcOffsetMinutes: data.utcOffsetMinutes,
    });
  });

/**
 * Results over time, stacked by conclusion, from a subquery with `startedAt`
 * and `conclusion` columns: runs, or one job's runs.
 */
export async function resultHistogram(
  clickhouse: { query: ClickhouseQuery },
  input: {
    sql: string;
    params: Record<string, unknown>;
    fromDate: Date;
    toDate: Date;
    histogramBuckets: number;
    utcOffsetMinutes: number;
  },
): Promise<RunHistogramBucket[]> {
  const intervalSeconds = bucketSeconds(input.fromDate, input.toDate, input.histogramBuckets);

  // Shifting by the viewer's offset puts bucket edges on the viewer's clock,
  // matching bucketStartMs.
  const rows = await clickhouse.query<RunHistogramRowRaw>(
    `
      SELECT
        toInt64(
          intDiv(toInt64(toUnixTimestamp(startedAt)) + {utcOffset:Int64}, {interval:UInt32})
            * {interval:UInt32}
            - {utcOffset:Int64}
        ) AS bucketEpoch,
        count() AS total,
        countIf(conclusion = 'success') AS success,
        countIf(conclusion = 'failure') AS failure,
        countIf(conclusion = 'cancellation') AS cancellation,
        countIf(conclusion NOT IN ('success', 'failure', 'cancellation')) AS other
      FROM (${input.sql})
      GROUP BY bucketEpoch
      ORDER BY bucketEpoch ASC
    `,
    { ...input.params, interval: intervalSeconds, utcOffset: input.utcOffsetMinutes * 60 },
  );

  return fillRunHistogramBuckets(
    rows,
    input.fromDate,
    input.toDate,
    intervalSeconds,
    input.utcOffsetMinutes,
  );
}

function makeRunHistogramBucket(
  bucketMs: number,
  intervalMs: number,
  row?: RunHistogramRowRaw,
): RunHistogramBucket {
  const date = new Date(bucketMs);
  const endDate = new Date(bucketMs + intervalMs);
  return {
    timestamp: date.toISOString(),
    endTimestamp: endDate.toISOString(),
    total: Number(row?.total ?? 0),
    success: Number(row?.success ?? 0),
    failure: Number(row?.failure ?? 0),
    cancellation: Number(row?.cancellation ?? 0),
    other: Number(row?.other ?? 0),
  };
}

/**
 * Densifies the sparse grouped rows into one contiguous bucket per interval so
 * the chart shows gaps as empty bars instead of collapsing them.
 */
function fillRunHistogramBuckets(
  rows: RunHistogramRowRaw[],
  fromDate: Date,
  toDate: Date,
  intervalSeconds: number,
  utcOffsetMinutes: number,
): RunHistogramBucket[] {
  const intervalMs = intervalSeconds * 1000;
  const startMs = bucketStartMs(fromDate.getTime(), intervalSeconds, utcOffsetMinutes);
  const endMs = bucketStartMs(toDate.getTime(), intervalSeconds, utcOffsetMinutes);
  const rowsByBucket = new Map(rows.map((row) => [Number(row.bucketEpoch) * 1000, row]));
  const buckets: RunHistogramBucket[] = [];
  for (let bucketMs = startMs; bucketMs <= endMs; bucketMs += intervalMs) {
    buckets.push(makeRunHistogramBucket(bucketMs, intervalMs, rowsByBucket.get(bucketMs)));
  }
  return buckets;
}

export const searchRuns = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(SearchRunsInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const rows = await clickhouse.query<RunRootRow>(
      `
        SELECT *
        FROM (${runRootsSql([
          "Timestamp >= now() - INTERVAL 90 DAY",
          `(${RUN_ID} LIKE {pattern:String} OR ${WORKFLOW_NAME} ILIKE {pattern:String})`,
        ])})
        ORDER BY startedAt DESC
        LIMIT 5
      `,
      { pattern: `%${data.query}%` },
    );

    return rows.map((row) => ({
      traceId: row.traceId,
      runId: row.runId,
      workflowName: row.workflowName || "Workflow",
      repo: row.repo,
      branch: row.branch,
      conclusion: row.conclusion,
      timestamp: runStartedAt(row),
    }));
  });
