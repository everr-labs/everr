import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import { type CiScope, scopeConditions, scopeParams } from "../ci-scope";
import { jobRunsSql, nonEmptyResourceAttribute } from "../run-query-helpers";
import type { FlakyItem } from "./schemas";

/** How many flaky jobs it names at most. */
const MAX_FLAKY = 20;

/**
 * Jobs in the scope that both passed and failed on the same commit in the
 * range, as when a re-run passes. Most commits first.
 */
export async function flakyJobs(
  clickhouse: { query: ClickhouseQuery },
  scope: CiScope,
): Promise<FlakyItem[]> {
  const rows = await clickhouse.query<{
    repo: string;
    workflowName: string;
    jobName: string;
    commits: string;
    lastSeenMs: string;
    latestFailure: [string, string];
  }>(
    `SELECT repo, workflowName, jobName,
        count() AS commits,
        max(lastFailureMs) AS lastSeenMs,
        argMax(failure, lastFailureMs) AS latestFailure
      FROM (
        SELECT repo, workflowName, name AS jobName, headSha,
          maxIf(startMs, conclusion = 'failure') AS lastFailureMs,
          argMaxIf((traceId, jobId), startMs, conclusion = 'failure') AS failure
        FROM (${jobRunsSql([
          nonEmptyResourceAttribute("vcs.ref.head.revision"),
          ...scopeConditions(scope, { jobs: true }),
        ])})
        GROUP BY repo, workflowName, jobName, headSha
        HAVING countIf(conclusion = 'failure') > 0 AND countIf(conclusion = 'success') > 0
      )
      GROUP BY repo, workflowName, jobName
      ORDER BY commits DESC, lastSeenMs DESC
      LIMIT ${MAX_FLAKY}`,
    scopeParams(scope),
  );
  return rows.map((row) => ({
    kind: "flaky",
    subject: { repo: row.repo, workflowName: row.workflowName, jobName: row.jobName },
    commits: Number(row.commits),
    lastSeenMs: Number(row.lastSeenMs),
    latestFailure: { traceId: row.latestFailure[0], jobId: row.latestFailure[1] },
  }));
}
