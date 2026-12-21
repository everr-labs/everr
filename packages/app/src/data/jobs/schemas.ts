import { UtcOffsetMinutesSchema } from "@everr/ui/lib/bucket";
import { z } from "zod";
import { JobScopeSchema } from "../ci-scope";

export const JobHistogramInputSchema = JobScopeSchema.extend({
  histogramBuckets: z.number().int().min(12).max(240).default(80),
  utcOffsetMinutes: UtcOffsetMinutesSchema.default(0),
});

/** The step GitHub marked as failed in a job run. */
export interface FailingStep {
  number: string;
  name: string;
}

/** A job's failures at one step. */
export interface FailureGroup {
  jobName: string;
  /** The step that failed; undefined for failures with no failed step. */
  stepName?: string;
  count: number;
  branches: string[];
  firstSeenMs: number;
  lastSeenMs: number;
  /** The latest failure, to open it. */
  latest: { traceId: string; jobId: string; runId: string; stepNumber?: string };
}

export interface JobRunItem {
  traceId: string;
  jobId: string;
  runId: string;
  runAttempt: number;
  branch: string;
  conclusion: string;
  startMs: number;
  durationMs: number;
  queuedMs?: number;
  /** For a failed run: the step GitHub marked as failed, when one did. */
  failingStep?: FailingStep;
}

/** Where a run failed: its first failed job, and the step GitHub marked as failed in it. */
export interface RunFailedAt {
  jobId: string;
  jobName: string;
  stepNumber?: string;
  stepName?: string;
}
