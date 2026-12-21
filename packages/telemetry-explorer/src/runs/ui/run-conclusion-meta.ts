import type { RunHistogramBucket } from "../schemas";

// The keys the histogram stacks by. `other` rolls up every other result
// (skipped, timed out, …).
export const RUN_HISTOGRAM_KEYS = [
  "success",
  "failure",
  "cancellation",
  "other",
] as const satisfies readonly (keyof RunHistogramBucket)[];
export type RunHistogramKey = (typeof RUN_HISTOGRAM_KEYS)[number];

// The same colors as `ConclusionIcon`, so a bar and its run's icon match.
// Cancelled and other runs both have muted icons; other is fainter here so
// the two stay apart in a stacked bar.
export const RUN_CONCLUSION_META = {
  success: {
    label: "Success",
    chartColor: "var(--success)",
  },
  failure: {
    label: "Failure",
    chartColor: "var(--destructive)",
  },
  cancellation: {
    label: "Cancelled",
    chartColor: "var(--muted-foreground)",
  },
  other: {
    label: "Other",
    chartColor: "color-mix(in oklch, var(--muted-foreground) 45%, transparent)",
  },
} satisfies Record<RunHistogramKey, { label: string; chartColor: string }>;
