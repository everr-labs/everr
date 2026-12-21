import { attributeExists, attributeText } from "@everr/telemetry-explorer/sql";

interface RunSummarySubqueryOptions {
  whereClause: string;
  groupByExpr: string;
  groupByAlias: string;
  includeRunAttempt?: boolean;
  includeDuration?: boolean;
  includeSender?: boolean;
  includeJobCount?: boolean;
}

/** Text of a resource attribute: `toString(ResourceAttributes.`key`)`. */
export function resourceAttribute(key: string): string {
  return attributeText("ResourceAttributes", key);
}

const PIPELINE_RESULT = resourceAttribute("cicd.pipeline.result");
const TASK_RESULT = resourceAttribute("cicd.pipeline.task.run.result");

export const CONCLUSION_EXPR = `coalesce(nullIf(argMaxIf(${PIPELINE_RESULT}, Timestamp, ${PIPELINE_RESULT} != ''), ''), argMaxIf(${TASK_RESULT}, Timestamp, ${TASK_RESULT} != ''))`;

/**
 * Presence + non-empty check for a resource attribute. The `has` term on the
 * keys array lets the `idx_res_attr_keys` bloom skip index prune granules
 * that lack the key before the value is read.
 */
export function nonEmptyResourceAttribute(key: string): string {
  return `${attributeExists("ResourceAttributes", key)} AND ${resourceAttribute(key)} != ''`;
}

/** Equality on a resource attribute, key-index-prunable via the keys array. */
export function resourceAttributeEquals(key: string, param: string): string {
  return `${attributeExists("ResourceAttributes", key)} AND ${resourceAttribute(key)} = {${param}:String}`;
}

/**
 * Builds a run-level deduplication subquery over traces.
 * Collapses multiple spans into one row per run grouping key.
 */
export function runSummarySubquery({
  whereClause,
  groupByExpr,
  groupByAlias,
  includeRunAttempt = false,
  includeDuration = false,
  includeSender = false,
  includeJobCount = false,
}: RunSummarySubqueryOptions): string {
  const selects: string[] = [
    `${groupByExpr} as ${groupByAlias}`,
    `anyLast(${resourceAttribute("cicd.pipeline.run.id")}) as run_id`,
    `anyLast(${resourceAttribute("cicd.pipeline.name")}) as workflowName`,
    `anyLast(${resourceAttribute("vcs.repository.name")}) as repo`,
    `anyLast(${resourceAttribute("vcs.ref.head.name")}) as branch`,
    `${CONCLUSION_EXPR} as conclusion`,
    "max(Timestamp) as timestamp",
  ];

  if (includeRunAttempt) {
    selects.push(
      `anyLast(toUInt32OrZero(${resourceAttribute("everr.github.workflow_job.run_attempt")})) as run_attempt`,
    );
  }
  if (includeDuration) {
    selects.push(`max(Duration) / 1000000 as duration`);
  }
  if (includeSender) {
    selects.push(`max(${resourceAttribute("cicd.pipeline.task.run.sender.login")}) as sender`);
  }
  if (includeJobCount) {
    selects.push("count(*) as jobCount");
  }

  return `SELECT
    ${selects.join(",\n    ")}
  FROM traces
  WHERE ${whereClause}
  GROUP BY ${groupByAlias}`;
}

/**
 * The span the collector writes once per finished workflow run: the trace
 * root, carrying the run-level result. Unfinished runs have none, so only
 * completed runs match.
 */
export const RUN_ROOT_SPAN_CONDITION = `ServiceName = 'github-actions'
    AND ParentSpanId = ''
    AND ${nonEmptyResourceAttribute("cicd.pipeline.result")}`;

/** One run's fields, read from its root span. */
export const RUN_ROOT_COLUMNS = `TraceId AS traceId,
    ${resourceAttribute("cicd.pipeline.run.id")} AS runId,
    toUInt32OrZero(${resourceAttribute("everr.github.workflow_run.run_attempt")}) AS runAttempt,
    ${resourceAttribute("cicd.pipeline.name")} AS workflowName,
    ${resourceAttribute("vcs.repository.name")} AS repo,
    ${resourceAttribute("vcs.ref.head.name")} AS branch,
    ${resourceAttribute("vcs.ref.head.revision")} AS headSha,
    ${resourceAttribute("cicd.pipeline.result")} AS conclusion,
    coalesce(
      nullIf(${resourceAttribute("everr.github.workflow_run.triggering_actor.login")}, ''),
      ${resourceAttribute("everr.github.workflow_run.actor.login")}
    ) AS sender,
    coalesce(
      nullIf(${resourceAttribute("everr.git.head_commit.message")}, ''),
      ${resourceAttribute("everr.github.workflow_run.display_title")}
    ) AS displayTitle,
    ${resourceAttribute("cicd.pipeline.run.url.full")} AS htmlUrl,
    ${resourceAttribute("everr.git.pull_requests.url")} AS pullRequestUrls,
    Timestamp AS startedAt,
    toUnixTimestamp64Milli(Timestamp) AS startedAtMs,
    intDiv(Duration, 1000000) AS durationMs`;

export type RunRootRow = {
  traceId: string;
  runId: string;
  runAttempt: string | number;
  workflowName: string;
  repo: string;
  branch: string;
  headSha: string;
  conclusion: string;
  sender: string;
  displayTitle: string;
  htmlUrl: string;
  pullRequestUrls: string;
  startedAtMs: string | number;
  durationMs: string | number;
};

/** When the run started: the time the runs pages show, filter and sort by. */
export function runStartedAt(row: Pick<RunRootRow, "startedAtMs">): string {
  return new Date(Number(row.startedAtMs)).toISOString();
}

/**
 * The time span of the trace named by `{traceId:String}`, read from the
 * TraceId-sorted lookup table. `traces` isn't sorted by TraceId, so bounding a
 * point lookup with `IN_TRACE_WINDOW` keeps it to the days the run covers
 * instead of every partition. The lookup's End is truncated to the second,
 * hence the extra second.
 */
export const TRACE_WINDOW = `WITH (
    SELECT tuple(
      toDateTime64(min(Start), 9),
      toDateTime64(max(End), 9) + INTERVAL 1 SECOND
    )
    FROM traces_trace_id_ts
    WHERE TraceId = {traceId:String}
  ) AS traceWindow`;

export const IN_TRACE_WINDOW = "Timestamp BETWEEN traceWindow.1 AND traceWindow.2";
