import { toClickHouseDateTime } from "@everr/ui/lib/time-range";
import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import type { CiScope } from "../ci-scope";
import { firstFailedJobs } from "../run-failures";
import {
  FINISHED,
  nonEmptyResourceAttribute,
  resourceAttribute,
  resourceAttributeEquals,
  type RunRootRow,
  runRootsSql,
} from "../run-query-helpers";
import type { FailingItem, RunRef } from "./schemas";

/**
 * How far back it looks for a workflow's latest runs. Whether the default
 * branch is failing is about now, so the page's time range doesn't apply.
 */
const WINDOW_DAYS = 30;
/** How many of a workflow's latest default-branch runs it reads. */
const RUNS_READ = 30;

/** A run on its repository's default branch, as GitHub reported it. */
const ON_DEFAULT_BRANCH = `${nonEmptyResourceAttribute("everr.github.repository.default_branch")}
      AND ${resourceAttribute("vcs.ref.head.name")} = ${resourceAttribute("everr.github.repository.default_branch")}`;

const runRef = (row: Pick<RunRootRow, "traceId" | "runId" | "startedAtMs">): RunRef => ({
  traceId: row.traceId,
  runId: row.runId,
  startMs: Number(row.startedAtMs),
});

/**
 * Workflows in the scope whose latest finished run on the default branch
 * failed, newest first: how many runs in a row failed, since which run, and
 * where the latest one failed. At a job's level, only workflows whose latest
 * run failed at that job.
 */
export async function failingOnDefaultBranch(
  clickhouse: { query: ClickhouseQuery },
  scope: CiScope,
): Promise<FailingItem[]> {
  const sinceMs = Date.now() - WINDOW_DAYS * 86_400_000;
  const rows = await clickhouse.query<RunRootRow>(
    `SELECT * FROM (${runRootsSql([
      "Timestamp >= fromUnixTimestamp64Milli({sinceMs:Int64})",
      ON_DEFAULT_BRANCH,
      ...(scope.repo ? [resourceAttributeEquals("vcs.repository.name", "repo")] : []),
      ...(scope.workflowName
        ? [resourceAttributeEquals("cicd.pipeline.name", "workflowName")]
        : []),
    ])})
      WHERE ${FINISHED}
      ORDER BY startedAtMs DESC
      LIMIT ${RUNS_READ} BY repo, workflowName`,
    { sinceMs, repo: scope.repo ?? "", workflowName: scope.workflowName ?? "" },
  );

  const byWorkflow = new Map<string, RunRootRow[]>();
  for (const row of rows) {
    const key = `${row.repo}\n${row.workflowName}`;
    const runs = byWorkflow.get(key) ?? [];
    runs.push(row);
    byWorkflow.set(key, runs);
  }

  const failing: Omit<FailingItem, "job">[] = [];
  for (const runs of byWorkflow.values()) {
    const [latest] = runs;
    if (latest?.conclusion !== "failure") continue;
    const streak = runs.findIndex((run) => run.conclusion !== "failure");
    const failed = streak === -1 ? runs.length : streak;
    failing.push({
      kind: "failing",
      subject: { repo: latest.repo, workflowName: latest.workflowName },
      branch: latest.branch,
      runs: failed,
      since: runRef(runs[failed - 1] ?? latest),
      latest: runRef(latest),
    });
  }

  const failedAt = await firstFailedJobs(
    clickhouse,
    failing.map((item) => item.latest.traceId),
    toClickHouseDateTime(new Date(sinceMs)),
  );
  return failing
    .map((item): FailingItem => ({ ...item, job: failedAt.get(item.latest.traceId) }))
    .filter((item) => !scope.jobName || item.job?.jobName === scope.jobName)
    .sort((a, b) => b.latest.startMs - a.latest.startMs);
}
