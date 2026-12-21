import type { RunFailedAt } from "../jobs/schemas";

/** A run, to link to it. */
export interface RunRef {
  traceId: string;
  runId: string;
  startMs: number;
}

/** The workflow, or one of its jobs, an item is about. */
export interface AttentionSubject {
  repo: string;
  workflowName: string;
  /** The job; undefined when the item is about the whole workflow. */
  jobName?: string;
}

/** A workflow whose latest runs on its repository's default branch failed. */
export interface FailingItem {
  kind: "failing";
  subject: AttentionSubject;
  branch: string;
  /** How many runs in a row failed, the latest one included. */
  runs: number;
  /** The first of the failed runs. */
  since: RunRef;
  latest: RunRef;
  /** The first failed job of the latest run, and the step GitHub marked as failed. */
  job?: RunFailedAt;
}

/** What a change compares. */
export type ChangeMetric = "failureRate" | "duration" | "queue" | "runnerMinutes";

/** A job or workflow whose number got worse (higher) between the previous period and this one. */
export interface ChangeItem {
  kind: "change";
  subject: AttentionSubject;
  metric: ChangeMetric;
  before: number;
  after: number;
}

/** A job that both passed and failed on the same commits. */
export interface FlakyItem {
  kind: "flaky";
  subject: AttentionSubject & { jobName: string };
  /** Commits the job both passed and failed on. */
  commits: number;
  lastSeenMs: number;
  /** The latest failed run of the job on such a commit. */
  latestFailure: { traceId: string; jobId: string };
}

/** One thing to look at in a scope. */
export type AttentionItem = FailingItem | ChangeItem | FlakyItem;

/** What needs attention in a scope, most urgent first. */
export interface CiAttention {
  items: AttentionItem[];
  /** How many repositories ran CI in the scope; 1 when the scope is one repository. */
  repos: number;
}
