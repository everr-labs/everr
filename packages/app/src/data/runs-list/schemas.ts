import { RUN_STATUS_FILTERS } from "@everr/telemetry-explorer/runs";
import { UtcOffsetMinutesSchema } from "@everr/ui/lib/bucket";
import { ExactTimeRangeSchema } from "@everr/ui/lib/time-range";
import { z } from "zod";

// What the run volume histogram filters on.
const RunsFilterShape = {
  timeRange: ExactTimeRangeSchema,
  repos: z.array(z.string()).optional(),
  branches: z.array(z.string()).optional(),
  conclusions: z.array(z.enum(RUN_STATUS_FILTERS)).optional(),
  workflowNames: z.array(z.string()).optional(),
  runId: z.string().optional(),
};

export const RunsHistogramInputSchema = z.object({
  ...RunsFilterShape,
  histogramBuckets: z.number().int().min(12).max(240).default(80),
  utcOffsetMinutes: UtcOffsetMinutesSchema.default(0),
});
export type RunsHistogramInput = z.infer<typeof RunsHistogramInputSchema>;

export interface RunHistogramBucket {
  timestamp: string;
  endTimestamp: string;
  total: number;
  success: number;
  failure: number;
  cancellation: number;
  other: number;
}

export const SearchRunsInputSchema = z.object({
  query: z.string().min(1),
});
