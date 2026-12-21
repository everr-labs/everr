import { ConclusionIcon, RUN_CONCLUSION_META } from "@everr/telemetry-explorer/runs";
import { ScrollArea } from "@everr/ui/components/scroll-area";
import { formatDuration } from "@everr/ui/lib/formatting";
import { cn } from "@everr/ui/lib/utils";
import type { ReactNode } from "react";

export interface TimelineJob {
  jobId: string;
  name: string;
  conclusion: string;
  /** When the job started running, Unix ms. */
  startMs: number;
  durationMs: number;
  /** How long it waited for a runner first. */
  queuedMs?: number;
  /** Extra text for the bar's tooltip, such as its cost. */
  detail?: string;
}

// The runs chart colors, so a job bar reads like the runs histogram.
const BAR_COLOR: Record<string, string> = {
  success: RUN_CONCLUSION_META.success.chartColor,
  failure: RUN_CONCLUSION_META.failure.chartColor,
};
const TICKS = [25, 50, 75];
const GRID = "grid grid-cols-[minmax(8rem,30%)_minmax(0,1fr)]";

/**
 * A run's jobs on its own clock, laid out like the trace waterfall: one row
 * per job, from the run's start to its finish. The faint segment before a bar
 * is the time the job waited for a runner.
 */
export function JobTimeline({
  startMs,
  durationMs,
  jobs,
  selectedJobId,
  renderName,
  className,
}: {
  /** The run's start, Unix ms. */
  startMs: number;
  /** The run's start to finish. */
  durationMs: number;
  jobs: TimelineJob[];
  selectedJobId?: string;
  /** Wraps a job's name, for example in a link to the job. */
  renderName?: (job: TimelineJob, name: ReactNode) => ReactNode;
  className?: string;
}) {
  // A job can end after the run's recorded end by a rounding margin; widen the
  // window so every bar fits.
  const endMs = Math.max(startMs + durationMs, ...jobs.map((job) => job.startMs + job.durationMs));
  const span = endMs - startMs;
  const toPct = (ms: number) => (span > 0 ? ((ms - startMs) / span) * 100 : 0);

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className={cn(GRID, "shrink-0 border-b")}>
        <div className="px-3 pt-1.5 text-[10px] text-muted-foreground">Job</div>
        <div
          aria-hidden
          className="flex h-7 justify-between px-2 font-mono text-[10px] text-muted-foreground"
        >
          {Array.from({ length: 5 }, (_, i) => (
            <span key={i} className="pt-1.5">
              {formatDuration((span * i) / 4, "ms")}
            </span>
          ))}
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {jobs.map((job) => {
          // A skipped job never ran, so its lane stays empty.
          const ran = job.conclusion !== "skip";
          const queuedFrom =
            ran && job.queuedMs ? Math.max(toPct(job.startMs - job.queuedMs), 0) : undefined;
          const left = toPct(job.startMs);
          const width = toPct(job.startMs + job.durationMs) - left;
          const color = BAR_COLOR[job.conclusion] ?? "var(--muted-foreground)";
          const name = (
            <span className="truncate" title={job.name}>
              {job.name}
            </span>
          );
          const tooltip = [
            job.name,
            job.conclusion,
            formatDuration(job.durationMs, "ms"),
            job.queuedMs ? `queued ${formatDuration(job.queuedMs, "ms")}` : undefined,
            job.detail,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div
              key={job.jobId}
              className={cn(
                GRID,
                "h-9 border-b border-border/40 last:border-b-0 hover:bg-muted/40",
                job.jobId === selectedJobId && "bg-accent",
              )}
              data-job-id={job.jobId}
            >
              <div className="flex min-w-0 items-center gap-2 px-3 text-xs">
                <ConclusionIcon conclusion={job.conclusion} className="size-3.5 shrink-0" />
                {renderName ? renderName(job, name) : name}
              </div>
              <div className="relative min-w-0 overflow-hidden" title={tooltip}>
                {TICKS.map((tick) => (
                  <span
                    key={tick}
                    className="absolute inset-y-0 border-l border-border/40"
                    style={{ left: `${tick}%` }}
                  />
                ))}
                {queuedFrom !== undefined && (
                  <span
                    className="absolute top-2 h-5 rounded-l-sm opacity-25"
                    style={{
                      left: `${queuedFrom}%`,
                      width: `${left - queuedFrom}%`,
                      backgroundColor: color,
                    }}
                    data-segment="queued"
                  />
                )}
                {ran && (
                  <span
                    className="absolute top-2 flex h-5 min-w-px items-center overflow-hidden rounded-sm px-1.5 font-mono text-[10px] text-white"
                    style={{ left: `${left}%`, width: `${width}%`, backgroundColor: color }}
                    data-segment="running"
                  >
                    {formatDuration(job.durationMs, "ms")}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </ScrollArea>
    </div>
  );
}
