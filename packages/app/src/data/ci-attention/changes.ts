import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import { type CiScope, scopeConditions, scopeParams } from "../ci-scope";
import { jobRunsSql, RAN } from "../run-query-helpers";
import type { ChangeItem, ChangeMetric } from "./schemas";

/** A change is shown only when both periods have this many runs (of the kind it measures). */
const MIN_RUNS = 5;
/** How many changes it names at most. */
const MAX_CHANGES = 10;

/** One job's or workflow's numbers over one period. */
interface PeriodStats {
  repo: string;
  workflowName: string;
  /** Empty for the whole workflow. */
  jobName: string;
  current: number;
  runs: string;
  failures: string;
  successes: string;
  p50SuccessMs: string | null;
  p50QueuedMs: string | null;
  runnerMs: string;
}

/**
 * How each change is measured: at which level, when both periods have enough
 * runs to compare, its value, and the smallest rise (and share of itself)
 * that counts as worse. Smaller moves are noise, not news. Every value is
 * worse higher.
 */
const CHANGES: {
  metric: ChangeMetric;
  level: "job" | "workflow";
  enough: (period: PeriodStats) => boolean;
  value: (period: PeriodStats) => number;
  minRise: number;
  minRelative?: number;
}[] = [
  {
    metric: "failureRate",
    level: "job",
    enough: (p) => Number(p.runs) >= MIN_RUNS,
    value: (p) => Math.round((Number(p.failures) * 1000) / Number(p.runs)) / 10,
    minRise: 10,
  },
  {
    metric: "duration",
    level: "job",
    enough: (p) => Number(p.successes) >= MIN_RUNS,
    value: (p) => Number(p.p50SuccessMs) || 0,
    minRise: 30_000,
    minRelative: 0.25,
  },
  {
    metric: "queue",
    level: "workflow",
    enough: (p) => Number(p.runs) >= MIN_RUNS,
    value: (p) => Math.max(0, Number(p.p50QueuedMs) || 0),
    minRise: 30_000,
    minRelative: 0.25,
  },
  {
    metric: "runnerMinutes",
    level: "workflow",
    enough: () => true,
    value: (p) => Math.round(Number(p.runnerMs) / 60_000),
    minRise: 30,
    minRelative: 0.25,
  },
];

/**
 * How much worse a number got, as a share of what it was, or null when it
 * didn't get worse by at least `minRise` (and `minRelative` of itself). The
 * share is of at least `minRise`, so a rise from 0 ranks by its size rather
 * than as infinitely large, and changes of any number rank against each other.
 */
function worsening(before: number, after: number, minRise: number, minRelative = 0) {
  const rise = after - before;
  if (rise < minRise || (before > 0 && rise / before < minRelative)) return null;
  return rise / Math.max(before, minRise);
}

/**
 * Jobs and workflows in the scope whose failure rate, duration (of passing
 * runs), queue time or runner minutes got the most worse between the
 * previous period and this one, most worse first. Every branch counts. A
 * job's level has only the job's own changes.
 */
export async function worseChanges(
  clickhouse: { query: ClickhouseQuery },
  scope: CiScope,
): Promise<ChangeItem[]> {
  // One pass: each job run counts for its job and, under an empty job name,
  // for its workflow.
  const rows = await clickhouse.query<PeriodStats>(
    `SELECT repo, workflowName, jobName,
        startMs >= {fromMs:Int64} AS current,
        countIf(${RAN}) AS runs,
        countIf(conclusion = 'failure') AS failures,
        countIf(conclusion = 'success') AS successes,
        -- Exact medians: quantile() samples past 8192 values.
        round(quantileExactInclusiveIf(0.5)(durationMs, conclusion = 'success')) AS p50SuccessMs,
        round(quantileExactInclusiveIf(0.5)(ifNull(queuedMs, 0), ${RAN})) AS p50QueuedMs,
        sumIf(durationMs, ${RAN}) AS runnerMs
      FROM (${jobRunsSql(scopeConditions(scope, { jobs: true, previous: true }))})
      ARRAY JOIN ${scope.jobName ? "[name]" : "[name, '']"} AS jobName
      GROUP BY repo, workflowName, jobName, current`,
    scopeParams(scope),
  );

  // Each job's and workflow's two periods, when it ran in both.
  const periods = new Map<string, { before?: PeriodStats; after?: PeriodStats }>();
  for (const row of rows) {
    const key = `${row.repo}\n${row.workflowName}\n${row.jobName}`;
    const entry = periods.get(key) ?? {};
    if (Number(row.current)) entry.after = row;
    else entry.before = row;
    periods.set(key, entry);
  }

  const changes: (ChangeItem & { weight: number })[] = [];
  for (const { before, after } of periods.values()) {
    if (!before || !after) continue;
    const level = after.jobName ? "job" : "workflow";
    const subject = {
      repo: after.repo,
      workflowName: after.workflowName,
      ...(after.jobName ? { jobName: after.jobName } : {}),
    };
    for (const change of CHANGES) {
      if (change.level !== level || !change.enough(before) || !change.enough(after)) continue;
      const from = change.value(before);
      const to = change.value(after);
      const weight = worsening(from, to, change.minRise, change.minRelative);
      if (weight !== null) {
        changes.push({
          kind: "change",
          subject,
          metric: change.metric,
          before: from,
          after: to,
          weight,
        });
      }
    }
  }

  return changes
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_CHANGES)
    .map(({ weight: _weight, ...change }) => change);
}
