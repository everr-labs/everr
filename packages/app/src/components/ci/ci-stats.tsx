import { cn } from "@everr/ui/lib/utils";
import type { CiStatKey, CiStats, CiTrendMetric } from "#app/data/ci-health/schemas.ts";
import { formatMs } from "#app/lib/formatting.ts";
import { formatCost } from "#app/lib/runner-pricing.ts";

const count = (value: number | null) => (value ?? 0).toLocaleString();
/**
 * A rate as the server rounds it, to one decimal. Not `formatPercent`, which
 * rounds from 10% up: 99.6% would read as 100%.
 */
export const rate = (value: number | null) => (value === null ? "-" : `${value}%`);

/** Which way a number should move. */
type Better = "up" | "down" | "neither";

/** How each number reads, formats and changes. */
const STAT: Record<CiStatKey, { format: (value: number | null) => string; better: Better }> = {
  runs: { format: count, better: "neither" },
  successRate: { format: rate, better: "up" },
  rerunRate: { format: rate, better: "down" },
  p95DurationMs: { format: formatMs, better: "down" },
  runnerMinutes: { format: count, better: "neither" },
  estimatedCost: {
    format: (value) => (value === null ? "-" : formatCost(value)),
    better: "neither",
  },
  failedMinutes: { format: count, better: "down" },
};

/**
 * The numbers every level shows, in the same order and words on the tiles and
 * in the tables under them.
 */
export const METRICS: { stat: CiTrendMetric; label: string; hint: string }[] = [
  {
    stat: "successRate",
    label: "Success rate",
    hint: "Finished runs on the default branch that passed",
  },
  {
    stat: "rerunRate",
    label: "Re-runs",
    hint: "Runs on any branch that were started again with GitHub's Re-run",
  },
  { stat: "p95DurationMs", label: "p95 duration", hint: "95% of runs finished within this" },
  { stat: "runnerMinutes", label: "Runner minutes", hint: "Time jobs ran on runners" },
  {
    stat: "estimatedCost",
    label: "Estimated cost",
    hint: "GitHub's list prices for its own runners, each job rounded up to a whole minute as GitHub bills it. Self-hosted runners count as $0. Runners without a known price, such as other providers' or your organization's larger runners, are left out",
  },
  {
    stat: "failedMinutes",
    label: "Failed minutes",
    hint: "Runner minutes of jobs that failed or were cancelled",
  },
];

/** Runner minutes a cost leaves out, in words. */
const unpricedText = (stats: CiStats) =>
  `${stats.unpricedMinutes.toLocaleString()} runner ${stats.unpricedMinutes === 1 ? "minute" : "minutes"} on runners without a known price`;

/**
 * A number as it reads. A cost that leaves out runners without a known price
 * says so: with a + after it, or as "unpriced" when no runner had a known
 * price. A success rate with no finished default-branch run says why it has none.
 */
export function StatValue({ stat, stats }: { stat: CiStatKey; stats: CiStats }) {
  const value = STAT[stat].format(stats[stat]);
  if (stat === "successRate" && stats.successRate === null) {
    return <span title="No run on the default branch passed or failed in this range">-</span>;
  }
  if (stat !== "estimatedCost" || stats.unpricedMinutes === 0) return value;
  if (stats.estimatedCost === null) {
    return (
      <span className="text-muted-foreground" title={`No known price: ${unpricedText(stats)}`}>
        unpriced
      </span>
    );
  }
  return (
    <span title={`Leaves out ${unpricedText(stats)}`}>
      {value}
      <span className="text-warning">+</span>
    </span>
  );
}

/** The change of a number since the previous period: ▲ or ▼, green when better, red when worse. */
export function Delta({
  stat,
  current,
  previous,
  className,
}: {
  stat: CiStatKey;
  current: CiStats;
  previous: CiStats | null;
  className?: string;
}) {
  const now = current[stat];
  const before = previous?.[stat];
  if (now === null || before === null || before === undefined) return null;
  // A cost that leaves runners out can't be compared: moving jobs to an
  // unpriced runner would read as a saving.
  if (stat === "estimatedCost" && (current.unpricedMinutes > 0 || previous?.unpricedMinutes)) {
    return null;
  }
  const { better, format } = STAT[stat];
  const diff = now - before;
  // A change is relative to what it was, so rows of any size compare. A rate
  // is already a share, so its change is in percentage points ("pts"), not a
  // relative %: a share of a share would read as nonsense.
  const rateChange = stat === "successRate" || stat === "rerunRate";
  const points = Math.round(Math.abs(diff) * 10) / 10;
  const size = rateChange
    ? `${points} pts`
    : before === 0
      ? "from 0"
      : `${Math.round((Math.abs(diff) * 100) / before)}%`;
  if (diff === 0 || (rateChange && points === 0) || size === "0%") return null;
  const up = diff > 0;
  const tone =
    better === "neither"
      ? "text-muted-foreground"
      : up === (better === "up")
        ? "text-success"
        : "text-destructive";
  return (
    <span
      className={cn("tabular-nums whitespace-nowrap", tone, className)}
      title={`Was ${format(before)}`}
    >
      {up ? "▲" : "▼"} {size}
    </span>
  );
}
