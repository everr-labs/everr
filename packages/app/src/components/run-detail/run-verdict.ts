import { median } from "#app/lib/numeric.ts";
import type { RunSummary, Job, JobRun, Run, RunHistory } from "#app/data/runs/schemas.ts";

/** A job slower than this many times its usual duration is called out. */
const SLOW_RATIO = 1.5;
/** Below this, running or waiting longer than usual is noise, not news. */
const NOTABLE_MS = 30_000;

/**
 * How a failed job compares with its earlier runs. A failure is the same as
 * an earlier one when the job failed at the same step (or at no step both
 * times); failures at other steps are other problems.
 */
export type FailureVerdict =
  /** No earlier run failed this way. */
  | { kind: "new"; finishedRuns: number; lastPassing?: RunSummary }
  /** The runs right before this one failed this way too, since `firstFailing`. */
  | {
      kind: "ongoing";
      failedRuns: number;
      firstFailing: RunSummary;
      lastPassing?: RunSummary;
    }
  /** Earlier runs failed this way, but not the one right before. */
  | { kind: "intermittent"; failures: number; finishedRuns: number }
  /** Nothing to compare with. */
  | { kind: "unknown" };

/** Something that stands out about a job that ran. */
export interface JobFinding {
  job: Job;
  /** How much longer it ran than usual, when notable. */
  slowerBy?: { usualMs: number };
  /** How long it waited for a runner, when notable. */
  queued?: { usualMs: number };
}

const finished = (runs: JobRun[]) =>
  runs.filter((run) => run.conclusion === "success" || run.conclusion === "failure");

/** A job's earlier runs, newest first. */
export function jobRuns(history: RunHistory | null | undefined, jobName: string): JobRun[] {
  return history?.jobs[jobName] ?? [];
}

export function failureVerdict(
  history: RunHistory,
  jobName: string,
  failingStep: string | undefined,
): FailureVerdict {
  const runs = finished(jobRuns(history, jobName));
  if (runs.length === 0) return { kind: "unknown" };
  const runOf = (job: JobRun | undefined) =>
    job ? history.runs.find((run) => run.traceId === job.traceId) : undefined;
  const same = (run: JobRun) => run.conclusion === "failure" && run.failingStep === failingStep;

  const streak = runs.findIndex((run) => !same(run));
  const failedRuns = streak === -1 ? runs.length : streak;
  const lastPassing = runOf(runs.find((run) => run.conclusion === "success"));
  const firstFailing = failedRuns > 0 ? runOf(runs[failedRuns - 1]) : undefined;

  if (firstFailing) return { kind: "ongoing", failedRuns, firstFailing, lastPassing };
  const failures = runs.filter(same).length;
  if (failures === 0) return { kind: "new", finishedRuns: runs.length, lastPassing };
  return { kind: "intermittent", failures, finishedRuns: runs.length };
}

/** A job's usual duration: the median of its earlier successful runs. */
export function usualDurationMs(history: RunHistory | null | undefined, jobName: string) {
  return median(
    jobRuns(history, jobName)
      .filter((run) => run.conclusion === "success")
      .map((run) => run.durationMs),
  );
}

/** A job's usual wait for a runner. */
export function usualQueuedMs(history: RunHistory | null | undefined, jobName: string) {
  return median(jobRuns(history, jobName).map((run) => run.queuedMs ?? 0));
}

/** The run's usual duration: the median of the earlier successful runs. */
export function usualRunDurationMs(history: RunHistory) {
  return median(
    history.runs.filter((run) => run.conclusion === "success").map((run) => run.durationMs),
  );
}

export function isSlow(durationMs: number, usualMs: number | undefined): usualMs is number {
  return (
    usualMs !== undefined &&
    usualMs > 0 &&
    durationMs >= usualMs * SLOW_RATIO &&
    durationMs - usualMs >= NOTABLE_MS
  );
}

export function isLongQueue(queuedMs: number | undefined, usualMs: number | undefined) {
  return queuedMs !== undefined && queuedMs >= NOTABLE_MS && queuedMs >= (usualMs ?? 0) * 2;
}

/** Jobs of this run that ran much longer, or waited much longer, than usual. */
export function jobFindings(jobs: Job[], history: RunHistory): JobFinding[] {
  return jobs.flatMap((job) => {
    if (job.conclusion === "skip") return [];
    const usualMs = usualDurationMs(history, job.name);
    const usualQueue = usualQueuedMs(history, job.name);
    const finding: JobFinding = { job };
    if (isSlow(job.durationMs, usualMs)) finding.slowerBy = { usualMs };
    if (isLongQueue(job.queuedMs, usualQueue)) finding.queued = { usualMs: usualQueue ?? 0 };
    return finding.slowerBy || finding.queued ? [finding] : [];
  });
}

/** GitHub's page of the commits between two runs, on the run's own GitHub host. */
export function compareUrl(run: Pick<Run, "repo" | "htmlUrl">, baseSha: string, headSha: string) {
  if (!baseSha || !headSha || baseSha === headSha) return undefined;
  let origin = "https://github.com";
  try {
    if (run.htmlUrl) origin = new URL(run.htmlUrl).origin;
  } catch {
    // Keep github.com.
  }
  return `${origin}/${run.repo}/compare/${baseSha}...${headSha}`;
}
