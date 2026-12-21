import type { TimeRange } from "@everr/ui/lib/time-range";

export interface RunListItem {
  traceId: string;
  runId: string;
  runAttempt: number;
  workflowName: string;
  repo: string;
  branch: string;
  conclusion: string;
  duration: number;
  timestamp: string;
  sender: string;
  displayTitle?: string | null;
  headSha?: string | null;
}

// The conclusions a user can filter by. Matches the server enum.
export const RUN_STATUS_FILTERS = ["success", "failure", "cancellation"] as const;
export type RunStatusFilter = (typeof RUN_STATUS_FILTERS)[number];

/** What the run volume histogram counts. */
export interface RunsFilter {
  timeRange: TimeRange;
  repos?: string[];
  branches?: string[];
  conclusions?: RunStatusFilter[];
  workflowNames?: string[];
  runId?: string;
}

export interface RunsHistogramInput extends RunsFilter {
  histogramBuckets: number;
  /** The viewer's offset, so bars start at the viewer's midnight and hour. */
  utcOffsetMinutes: number;
}

export interface RunHistogramBucket {
  timestamp: string;
  endTimestamp: string;
  total: number;
  success: number;
  failure: number;
  cancellation: number;
  other: number;
}

export const DEFAULT_RUNS_HISTOGRAM_BUCKETS = 80;
