import { bucketSeconds, bucketStartMs } from "@everr/ui/lib/bucket";
import { ExactTimeRangeSchema, parseExactTimeRange } from "@everr/ui/lib/time-range";
import { z } from "zod";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import {
  RUN_ROOT_COLUMNS,
  RUN_ROOT_SPAN_CONDITION,
  type RunRootRow,
  resourceAttribute,
  runCompletedAt,
} from "../run-query-helpers";
import type {
  FilterOptions,
  RunHistogramBucket,
  RunListItem,
  RunsListInput,
  RunsListResult,
} from "./schemas";
import { RunsHistogramInputSchema, RunsListInputSchema, SearchRunsInputSchema } from "./schemas";

type RunsFilter = Omit<RunsListInput, "limit" | "offset" | "includeTotalCount">;

const REPO = resourceAttribute("vcs.repository.name");
const BRANCH = resourceAttribute("vcs.ref.head.name");
const WORKFLOW_NAME = resourceAttribute("cicd.pipeline.name");
const CONCLUSION = resourceAttribute("cicd.pipeline.result");
const RUN_ID = resourceAttribute("cicd.pipeline.run.id");

/**
 * The finished runs matching the filters, one row per run, as a subquery the
 * list, its count and the volume histogram all read from, so the three never
 * drift apart. Runs are placed in time by when they started.
 */
function filteredRunsSubquery(data: RunsFilter) {
  const { fromDate, toDate, fromISO, toISO } = parseExactTimeRange(data.timeRange);
  const clauses = [
    "Timestamp >= {fromTime:String}",
    "Timestamp <= {toTime:String}",
    RUN_ROOT_SPAN_CONDITION,
  ];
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

  // A redelivered webhook writes the root span again; keep one per run.
  const sql = `
    SELECT ${RUN_ROOT_COLUMNS}
    FROM traces
    WHERE ${clauses.join("\n      AND ")}
    LIMIT 1 BY TraceId`;

  return { sql, params, fromDate, toDate };
}

export const getRunsList = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RunsListInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const runs = filteredRunsSubquery(data);

    const rowsPromise = clickhouse.query<RunRootRow>(
      `
        SELECT *
        FROM (${runs.sql})
        ORDER BY startedAt DESC, traceId
        LIMIT {limit:UInt32}
        OFFSET {offset:UInt32}
      `,
      { ...runs.params, limit: data.limit, offset: data.offset },
    );

    // The total only feeds the list footer, which reads it from the first page,
    // so skip the extra count on every later infinite-scroll page.
    const countPromise = data.includeTotalCount
      ? clickhouse.query<{ count: string }>(
          `SELECT count() AS count FROM (${runs.sql})`,
          runs.params,
        )
      : null;

    const [rows, countRows] = await Promise.all([rowsPromise, countPromise]);

    return {
      runs: rows.map(mapRunRootRow),
      totalCount: countRows ? Number(countRows[0]?.count ?? 0) : undefined,
    } satisfies RunsListResult;
  });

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
    const intervalSeconds = bucketSeconds(runs.fromDate, runs.toDate, data.histogramBuckets);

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
        FROM (${runs.sql})
        GROUP BY bucketEpoch
        ORDER BY bucketEpoch ASC
      `,
      { ...runs.params, interval: intervalSeconds, utcOffset: data.utcOffsetMinutes * 60 },
    );

    return fillRunHistogramBuckets(
      rows,
      runs.fromDate,
      runs.toDate,
      intervalSeconds,
      data.utcOffsetMinutes,
    );
  });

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

const RunFilterOptionsInputSchema = z.object({
  timeRange: ExactTimeRangeSchema,
});

export const getRunFilterOptions = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(RunFilterOptionsInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const { fromISO, toISO } = parseExactTimeRange(data.timeRange);
    const rows = await clickhouse.query<FilterOptions>(
      `
        SELECT
          arraySort(groupUniqArrayIf(100)(${REPO}, ${REPO} != '')) AS repos,
          arraySort(groupUniqArrayIf(100)(${BRANCH}, ${BRANCH} != '')) AS branches,
          arraySort(groupUniqArrayIf(100)(${WORKFLOW_NAME}, ${WORKFLOW_NAME} != '')) AS workflowNames
        FROM traces
        WHERE Timestamp >= {fromTime:String}
          AND Timestamp <= {toTime:String}
          AND ${RUN_ROOT_SPAN_CONDITION}
      `,
      { fromTime: fromISO, toTime: toISO },
    );

    const row = rows[0];
    return {
      repos: row?.repos ?? [],
      branches: row?.branches ?? [],
      workflowNames: row?.workflowNames ?? [],
    } satisfies FilterOptions;
  });

export const searchRuns = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(SearchRunsInputSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const rows = await clickhouse.query<RunRootRow>(
      `
        SELECT ${RUN_ROOT_COLUMNS}
        FROM traces
        WHERE Timestamp >= now() - INTERVAL 90 DAY
          AND ${RUN_ROOT_SPAN_CONDITION}
          AND (${RUN_ID} LIKE {pattern:String} OR ${WORKFLOW_NAME} ILIKE {pattern:String})
        ORDER BY Timestamp DESC
        LIMIT 1 BY TraceId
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
      timestamp: runCompletedAt(row),
    }));
  });

function mapRunRootRow(row: RunRootRow): RunListItem {
  return {
    traceId: row.traceId,
    runId: row.runId,
    runAttempt: Number(row.runAttempt),
    workflowName: row.workflowName || "Workflow",
    repo: row.repo,
    branch: row.branch || "—",
    conclusion: row.conclusion,
    duration: row.conclusion === "skip" ? 0 : Number(row.durationMs),
    timestamp: runCompletedAt(row),
    sender: row.sender,
    displayTitle: row.displayTitle || null,
    headSha: row.headSha,
  };
}
