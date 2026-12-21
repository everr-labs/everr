import { z } from "zod";
import { CiScopeSchema } from "../ci-scope";

/** CI numbers over a period. */
export interface CiStats {
  runs: number;
  /** Percent of runs, on any branch, that were started again with GitHub's Re-run; null without any. */
  rerunRate: number | null;
  /** Percent of finished runs on the default branch that passed; null without any. */
  successRate: number | null;
  /** 95% of runs, skipped ones left out, finished within this; null without any. */
  p95DurationMs: number | null;
  runnerMinutes: number;
  /**
   * What the runners cost in US dollars at GitHub's list price, each job
   * rounded up to a whole minute as GitHub bills it. Self-hosted runners cost
   * nothing. A step costs its share of its runner's time, unrounded. Runners
   * without a known price, such as other providers', are left out: see
   * `unpricedMinutes`. Null when none of the runner time has a known price.
   */
  estimatedCost: number | null;
  /** Runner minutes on runners without a known price, left out of `estimatedCost`. */
  unpricedMinutes: number;
  /** Runner minutes of jobs that failed or were cancelled. */
  failedMinutes: number;
}

/** The numbers a trend follows. */
export type CiTrendMetric =
  | "successRate"
  | "rerunRate"
  | "p95DurationMs"
  | "runnerMinutes"
  | "estimatedCost"
  | "failedMinutes";

/** A scope's numbers: the range, the period before it, and the range's trend. */
export interface CiOverview {
  current: CiStats;
  /** Null when nothing ran in the previous period. */
  previous: CiStats | null;
  /** Each number over the range in equal buckets, oldest first; null for a bucket with nothing to measure. */
  trend: Record<CiTrendMetric, (number | null)[]>;
}

/**
 * A row of a stats table: a workflow, a job or a step, with how it did over
 * the range and in the period before it.
 */
export interface CiStatsRow {
  repo: string;
  workflowName: string;
  /** The workflow's, job's or step's name. */
  name: string;
  current: CiStats;
  /** Null when it did not run in the previous period. */
  previous: CiStats | null;
  /** Results of its latest runs on the default branch in the range, oldest first. */
  recent: string[];
}

/** The numbers a stats table can be ranked by. */
export const CI_STAT_KEYS = [
  "runs",
  "successRate",
  "rerunRate",
  "p95DurationMs",
  "runnerMinutes",
  "estimatedCost",
  "failedMinutes",
] as const satisfies (keyof CiStats)[];

/** A number a stats table can be ranked by. */
export type CiStatKey = (typeof CI_STAT_KEYS)[number];

/** How many rows a stats table shows at first, and how many more each time. */
export const CI_TABLE_PAGE = 50;

/** Which rows of a scope's stats table to fetch: ranked by `sort`, `limit` of them from `offset`. */
export const CiTableInputSchema = CiScopeSchema.extend({
  sort: z.enum(CI_STAT_KEYS).optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(500).default(CI_TABLE_PAGE),
});

/** Some rows of a stats table, how many it has in all, and how many repositories they come from. */
export interface CiStatsPage {
  rows: CiStatsRow[];
  total: number;
  repos: number;
}
