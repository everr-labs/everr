import { useTimeRange } from "@everr/telemetry-explorer/shell";
import { ConclusionIcon } from "@everr/telemetry-explorer/runs";
import { Button } from "@everr/ui/components/button";
import { Skeleton } from "@everr/ui/components/skeleton";
import { formatDuration } from "@everr/ui/lib/formatting";
import { formatRelativeTime } from "@everr/ui/lib/timestamp";
import { RetryError } from "@everr/ui/components/retry-error";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { CiListEmpty } from "#app/components/ci/ci-table.tsx";
import { JobTimeline } from "#app/components/ci/job-timeline.tsx";
import { workflowRunTimelinesOptions } from "#app/data/workflows/options.ts";
import { formatCost } from "#app/lib/runner-pricing.ts";

interface WorkflowJobTimelineProps {
  workflowName: string;
  repo: string;
}

export function WorkflowJobTimeline({ workflowName, repo }: WorkflowJobTimelineProps) {
  const { timeRange } = useTimeRange();
  const { data, isPending, isError, error, refetch } = useQuery(
    workflowRunTimelinesOptions({ timeRange, workflowName, repo }),
  );
  // Track the shown run by trace id: when the run set changes (new time range)
  // the id falls out of the list and we cleanly snap back to the newest run —
  // no effect-driven state reset needed.
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);

  const runs = data ?? [];
  const foundIndex = runs.findIndex((r) => r.traceId === selectedTraceId);
  const index = foundIndex >= 0 ? foundIndex : 0;
  const run = runs[index];
  const isNewest = index === 0;
  const isOldest = index === runs.length - 1;

  return (
    <div className="flex min-h-0 flex-col">
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- onKeyDown only lets arrow keys step runs while a real nav button inside is focused; the container itself exposes no pointer affordance and is not a focus target */}
      <div
        className="bg-muted/20 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b px-4 py-1.5 text-xs"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" && !isNewest) {
            e.preventDefault();
            setSelectedTraceId(runs[index - 1].traceId);
          } else if (e.key === "ArrowRight" && !isOldest) {
            e.preventDefault();
            setSelectedTraceId(runs[index + 1].traceId);
          }
        }}
      >
        {run ? (
          <>
            <nav aria-label="Runs" className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Newer run"
                disabled={isNewest}
                onClick={() => setSelectedTraceId(runs[index - 1].traceId)}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Older run"
                disabled={isOldest}
                onClick={() => setSelectedTraceId(runs[index + 1].traceId)}
              >
                <ChevronRight />
              </Button>
            </nav>
            <span className="text-muted-foreground tabular-nums">
              <span className="text-foreground font-medium">{index + 1}</span> of {runs.length}
            </span>
            <Link
              to="/cicd/runs/$traceId"
              params={{ traceId: run.traceId }}
              className="flex items-center gap-1.5 font-mono hover:underline"
            >
              <ConclusionIcon conclusion={run.conclusion} className="size-3.5" />
              {run.runId}
              {run.runAttempt > 1 && (
                <span className="text-muted-foreground">#{run.runAttempt}</span>
              )}
            </Link>
            <span className="text-muted-foreground">{formatRelativeTime(run.timestamp)}</span>
            <span className="text-muted-foreground tabular-nums">
              <span className="text-foreground">{formatDuration(run.wallClockMs, "ms")}</span> start
              to finish
            </span>
            {run.estimatedCost !== undefined && (
              <span className="text-muted-foreground font-mono">
                {formatCost(run.estimatedCost)}
              </span>
            )}
          </>
        ) : (
          <span className="text-muted-foreground">Job timeline</span>
        )}
      </div>
      {isPending ? (
        <Skeleton className="m-4 h-40" />
      ) : isError ? (
        <RetryError
          title="Could not load the job timeline"
          message={error.message}
          onRetry={() => void refetch()}
        />
      ) : run ? (
        <JobTimeline
          startMs={run.startMs}
          durationMs={run.wallClockMs}
          jobs={run.jobs.map((job) => ({
            ...job,
            detail: job.estimatedCost === undefined ? undefined : formatCost(job.estimatedCost),
          }))}
        />
      ) : (
        <CiListEmpty>No recent run with job timing.</CiListEmpty>
      )}
    </div>
  );
}
