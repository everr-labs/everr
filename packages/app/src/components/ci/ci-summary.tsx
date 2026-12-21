import { Skeleton } from "@everr/ui/components/skeleton";
import { cn } from "@everr/ui/lib/utils";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ciAttentionOptions } from "#app/data/ci-attention/options.ts";
import { ciOverviewOptions } from "#app/data/ci-health/options.ts";
import type { CiOverview } from "#app/data/ci-health/schemas.ts";
import type { CiScope } from "#app/data/ci-scope.ts";
import { SERIES_COLORS } from "../dashboards/visualizations/data-utils";
import { StatSparkline } from "../dashboards/visualizations/stat-chart/stat-sparkline";
import { AttentionSection } from "./ci-attention";
import { CI_PANEL } from "./ci-layout";
import { Delta, METRICS, StatValue } from "./ci-stats";

/** A scope's numbers, each with its change and its trend over the range. */
function StatTiles({ overview, period }: { overview: CiOverview | undefined; period: string }) {
  return (
    <div className={cn(CI_PANEL, "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6")}>
      {METRICS.map(({ stat, label, hint }) => {
        // Buckets with nothing to measure leave a gap at their place in the range.
        const points =
          overview?.trend[stat].flatMap((value, ts) => (value === null ? [] : [{ ts, value }])) ??
          [];
        return (
          <div
            key={stat}
            title={`${hint}. Changes are against the previous ${period}.`}
            className="border-border/60 relative -mr-px -mb-px flex h-28 flex-col items-center justify-center border-r border-b px-3 pb-7"
          >
            <p className="text-muted-foreground relative z-10 text-xs">{label}</p>
            {overview ? (
              <p className="relative z-10 flex items-baseline gap-2">
                <span className="text-2xl leading-tight font-semibold tabular-nums">
                  <StatValue stat={stat} stats={overview.current} />
                </span>
                <Delta
                  stat={stat}
                  current={overview.current}
                  previous={overview.previous}
                  className="text-xs"
                />
              </p>
            ) : (
              <Skeleton className="mt-1.5 h-7 w-20" />
            )}
            {stat === "estimatedCost" && overview && overview.current.unpricedMinutes > 0 && (
              // Out of the flow, so the number stays where every tile has it.
              <p className="text-muted-foreground absolute inset-x-0 bottom-8 z-10 text-center text-[11px]">
                leaves out {overview.current.unpricedMinutes.toLocaleString()} unpriced min
              </p>
            )}
            {points.length > 1 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3">
                <StatSparkline points={points} color={SERIES_COLORS[0] ?? "currentColor"} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The top of every CI level, from all of CI down to one job: its numbers,
 * then what needs attention in it.
 */
export function CiSummary({ scope, period }: { scope: CiScope; period: string }) {
  const keep = { placeholderData: keepPreviousData };
  const { data: overview } = useQuery({ ...ciOverviewOptions(scope), ...keep });
  const { data: attention } = useQuery({ ...ciAttentionOptions(scope), ...keep });

  return (
    <>
      <StatTiles overview={overview} period={period} />
      {/* A new scope starts collapsed. */}
      <AttentionSection key={JSON.stringify(scope)} scope={scope} attention={attention} />
    </>
  );
}
