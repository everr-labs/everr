import type { RunSummary } from "./runs/schemas";
import { attributeExists, attributeText } from "@everr/telemetry-explorer/sql";

/** Text of a resource attribute: `toString(ResourceAttributes.`key`)`. */
export function resourceAttribute(key: string): string {
  return attributeText("ResourceAttributes", key);
}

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
 * The span the collector writes once per finished workflow run: the trace
 * root, carrying the run-level result. Unfinished runs have none, so only
 * completed runs match.
 */
/** CI spans: runs, jobs and steps. The table's key starts with the service, so this narrows reads to CI. */
/** The number GitHub gave a step span; empty on other spans. */
export const STEP_NUMBER = "toString(SpanAttributes.`everr.github.workflow_job_step.number`)";
/** A step span GitHub marked as failed. */
export const STEP_FAILED = `${STEP_NUMBER} != '' AND lowerUTF8(StatusMessage) IN ('failure', 'failed')`;

/** A run, job or step that ran; a skipped one took no runner time. */
export const RAN = "conclusion != 'skip'";
/** A run, job or step that passed or failed, rather than being skipped or cancelled. */
export const FINISHED = "conclusion IN ('success', 'failure')";

export const CI_SPAN_CONDITION = "ServiceName = 'github-actions'";

const RUN_ROOT_SPAN_CONDITION = `${CI_SPAN_CONDITION}
    AND ParentSpanId = ''
    AND ${nonEmptyResourceAttribute("cicd.pipeline.result")}`;

/**
 * How long a job waited for a runner, from GitHub's created and started
 * times. Null when GitHub did not send both. Use it in a query grouped by job.
 */
export const JOB_QUEUED_MS = `dateDiff(
    'millisecond',
    parseDateTime64BestEffortOrNull(anyLast(${resourceAttribute("everr.github.workflow_job.created_at")}), 3),
    parseDateTime64BestEffortOrNull(anyLast(${resourceAttribute("everr.github.workflow_job.started_at")}), 3)
  )`;

/** A job's queue time from a `JOB_QUEUED_MS` column: only a positive wait counts. */
export function jobQueuedMs(value: string | number | null): number | undefined {
  return value !== null && Number(value) > 0 ? Number(value) : undefined;
}

/** One run's fields, read from its root span. */
const RUN_ROOT_COLUMNS = `TraceId AS traceId,
    ${resourceAttribute("cicd.pipeline.run.id")} AS runId,
    toUInt32OrZero(${resourceAttribute("everr.github.workflow_run.run_attempt")}) AS runAttempt,
    ${resourceAttribute("cicd.pipeline.name")} AS workflowName,
    ${resourceAttribute("vcs.repository.name")} AS repo,
    ${resourceAttribute("vcs.ref.head.name")} AS branch,
    ${resourceAttribute("everr.github.repository.default_branch")} AS defaultBranch,
    ${resourceAttribute("vcs.ref.head.revision")} AS headSha,
    ${resourceAttribute("cicd.pipeline.result")} AS conclusion,
    coalesce(
      nullIf(${resourceAttribute("everr.github.workflow_run.triggering_actor.login")}, ''),
      ${resourceAttribute("everr.github.workflow_run.actor.login")}
    ) AS sender,
    splitByChar('\\n', coalesce(
      nullIf(${resourceAttribute("everr.git.head_commit.message")}, ''),
      ${resourceAttribute("everr.github.workflow_run.display_title")}
    ))[1] AS displayTitle,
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
  /** The repository's default branch; empty for runs collected before it was recorded. */
  defaultBranch: string;
  headSha: string;
  conclusion: string;
  sender: string;
  /** The commit message's first line, else the run's title. */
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

/**
 * Every finished run matching `conditions`, one row per run, with the
 * `RUN_ROOT_COLUMNS` fields. Read runs only through this, so every page agrees
 * on a run's result, duration and time. A redelivered webhook writes the root
 * span again, hence the `LIMIT 1 BY`.
 */
export function runRootsSql(conditions: string[]): string {
  return `SELECT ${RUN_ROOT_COLUMNS}
    FROM traces
    WHERE ${[RUN_ROOT_SPAN_CONDITION, ...conditions].join("\n      AND ")}
    LIMIT 1 BY TraceId`;
}

/** A run as lists and comparisons show it. */
export function toRunSummary(row: RunRootRow): RunSummary {
  return {
    traceId: row.traceId,
    runId: row.runId,
    runAttempt: Number(row.runAttempt) || 1,
    conclusion: row.conclusion,
    branch: row.branch,
    headSha: row.headSha,
    title: row.displayTitle,
    startMs: Number(row.startedAtMs),
    durationMs: runDurationMs(row),
  };
}

/** A run's duration, with none for a skipped run. */
export function runDurationMs(row: Pick<RunRootRow, "conclusion" | "durationMs">): number {
  return row.conclusion === "skip" ? 0 : Number(row.durationMs);
}

/**
 * Every job run matching `conditions`, one row per job run: its run, name,
 * result, branch, start, duration and queue time. Conditions apply to job
 * spans (`traces`); step spans are left out.
 */
export function jobRunsSql(conditions: string[]): string {
  return `SELECT
      TraceId AS traceId,
      ${resourceAttribute("cicd.pipeline.task.run.id")} AS jobId,
      anyLast(${resourceAttribute("cicd.pipeline.task.name")}) AS name,
      anyLast(${resourceAttribute("cicd.pipeline.task.run.result")}) AS conclusion,
      anyLast(${resourceAttribute("vcs.ref.head.name")}) AS branch,
      anyLast(${resourceAttribute("everr.github.repository.default_branch")}) AS defaultBranch,
      anyLast(${resourceAttribute("vcs.ref.head.revision")}) AS headSha,
      anyLast(${resourceAttribute("vcs.repository.name")}) AS repo,
      anyLast(${resourceAttribute("cicd.pipeline.name")}) AS workflowName,
      anyLast(${resourceAttribute("cicd.pipeline.run.id")}) AS runId,
      anyLast(toUInt32OrZero(${resourceAttribute("everr.github.workflow_job.run_attempt")})) AS runAttempt,
      anyLast(${resourceAttribute("cicd.pipeline.worker.labels")}) AS labels,
      min(toUnixTimestamp64Milli(Timestamp)) AS startMs,
      intDiv(max(Duration), 1000000) AS durationMs,
      ${JOB_QUEUED_MS} AS queuedMs
    FROM traces
    WHERE ${[
      CI_SPAN_CONDITION,
      nonEmptyResourceAttribute("cicd.pipeline.task.run.id"),
      `${STEP_NUMBER} = ''`,
      ...conditions,
    ].join("\n      AND ")}
    GROUP BY traceId, jobId`;
}

export type JobRunRow = {
  traceId: string;
  jobId: string;
  name: string;
  conclusion: string;
  branch: string;
  /** Empty for job runs collected before the default branch was recorded. */
  defaultBranch: string;
  headSha: string;
  repo: string;
  workflowName: string;
  runId: string;
  runAttempt: string | number;
  /** The runner's labels, comma-separated. */
  labels: string;
  startMs: string | number;
  durationMs: string | number;
  queuedMs: string | number | null;
};
