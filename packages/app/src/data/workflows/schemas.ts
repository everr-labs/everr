import { z } from "zod";
import { WorkflowScopeSchema } from "../ci-scope";
import type { RunFailedAt } from "../jobs/schemas";
import type { RunSummary } from "../runs/schemas";

// ── Types ───────────────────────────────────────────────────────────────

/** A single job span positioned within its run's wall-clock window. */
export interface WorkflowRunGanttJob {
  jobId: string;
  name: string;
  conclusion: string;
  startMs: number;
  durationMs: number;
  /** How long it waited for a runner before starting. */
  queuedMs?: number;
  /** Undefined when its runner's price is not known. */
  estimatedCost?: number;
}

/** A run with its jobs laid out for a parallelization Gantt. */
export interface WorkflowRunGantt {
  runId: string;
  traceId: string;
  runAttempt: number;
  conclusion: string;
  timestamp: string;
  startMs: number;
  wallClockMs: number;
  /** Undefined unless every job's runner price is known. */
  estimatedCost?: number;
  jobs: WorkflowRunGanttJob[];
}

// ── Input Schemas ───────────────────────────────────────────────────────

/** The results a workflow's runs can be filtered by. */
export const RunResultSchema = z.enum(["success", "failure", "cancellation"]);

/** The workflow's runs to list, optionally on one branch or with one result. */
export const WorkflowRunsInputSchema = WorkflowScopeSchema.extend({
  branch: z.string().optional(),
  conclusion: RunResultSchema.optional(),
});
export type WorkflowRunsInput = z.infer<typeof WorkflowRunsInputSchema>;

/** One run of a workflow, as its Runs tab lists it. */
export interface WorkflowRunItem extends RunSummary {
  /** For a failed run: its first failed job and the step GitHub marked as failed. */
  failedAt?: RunFailedAt;
}
