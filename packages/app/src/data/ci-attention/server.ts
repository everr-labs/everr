import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import { type CiScope, CiScopeSchema, scopeConditions, scopeParams } from "../ci-scope";
import { runRootsSql } from "../run-query-helpers";
import { worseChanges } from "./changes";
import { failingOnDefaultBranch } from "./failing";
import { flakyJobs } from "./flaky";
import type { AttentionItem, CiAttention } from "./schemas";

type Detector = (
  clickhouse: { query: ClickhouseQuery },
  scope: CiScope,
) => Promise<AttentionItem[]>;

/**
 * What can need attention, most urgent first: each detector finds one kind of
 * item in a scope, ranked within its kind. Adding a kind is a detector here
 * and its row in `components/ci/ci-attention.tsx`.
 */
const DETECTORS: Detector[] = [failingOnDefaultBranch, worseChanges, flakyJobs];

/** What needs attention in a scope: every detector's items, in the detectors' order. */
export const getCiAttention = createAuthenticatedServerFn({ method: "GET" })
  .validator(CiScopeSchema)
  .handler(async ({ data, context: { clickhouse } }): Promise<CiAttention> => {
    const [found, repos] = await Promise.all([
      Promise.all(DETECTORS.map((detect) => detect(clickhouse, data))),
      data.repo
        ? 1
        : clickhouse
            .query<{ repos: string }>(
              `SELECT uniqExact(repo) AS repos FROM (${runRootsSql(scopeConditions(data))})`,
              scopeParams(data),
            )
            .then(([row]) => Number(row?.repos ?? 0)),
    ]);
    return { items: found.flat(), repos };
  });
