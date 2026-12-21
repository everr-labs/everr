export interface Run {
  traceId: string;
  runId: string;
  runAttempt: number;
  repo: string;
  branch: string;
  conclusion: string;
  workflowName: string;
  timestamp: string;
  /** When the run started, Unix ms. */
  startMs: number;
  /** Start to finish; 0 for a skipped run. */
  durationMs: number;
  headSha: string;
  /** The head commit message's first line, or the run's display title. */
  title: string;
  /** Who started the run. */
  sender: string;
  htmlUrl?: string;
  pullRequestUrls?: string[];
}

export interface Job {
  jobId: string;
  name: string;
  conclusion: string;
  durationMs: number;
  firstFailingStep?: number;
  /** When the job started running, Unix ms. */
  startMs: number;
  /** How long it waited for a runner before starting, when GitHub reported both times. */
  queuedMs?: number;
}

/** One earlier run of a job. */
export interface JobRun {
  /** The run it belongs to. */
  traceId: string;
  conclusion: string;
  durationMs: number;
  queuedMs?: number;
  /** For a failed run: the name of the step GitHub marked as failed, when one was. */
  failingStep?: string;
}

/** An earlier run of the same workflow. */
/** A run as lists and comparisons show it. */
export interface RunSummary {
  traceId: string;
  runId: string;
  runAttempt: number;
  conclusion: string;
  branch: string;
  headSha: string;
  /** The head commit message's first line, or the run's display title. */
  title: string;
  startMs: number;
  /** None for a skipped run. */
  durationMs: number;
}

/**
 * What a run is compared with: the workflow's earlier runs on the repository's
 * default branch, newest first, and each job's results in them.
 */
export interface RunHistory {
  branch: string;
  runs: RunSummary[];
  /** By job name, newest first. */
  jobs: Record<string, JobRun[]>;
}

export interface Step {
  stepNumber: string;
  name: string;
  conclusion: string;
  durationMs: number;
  startTime: number; // Unix ms
  endTime: number; // Unix ms
}

export interface LogEntry {
  timestamp: string;
  body: string;
}

/** A span of a CI run, as the errors page lists it next to an error. */
export interface Span {
  spanId: string;
  parentSpanId: string;
  name: string;
  duration: number; // ms
  conclusion: string;
  jobName?: string;
}
