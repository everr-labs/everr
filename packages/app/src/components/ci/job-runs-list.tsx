import { ConclusionIcon } from "@everr/telemetry-explorer/runs";
import { formatRelativeTime } from "@everr/ui/lib/timestamp";
import { cn } from "@everr/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import type { JobRunItem } from "#app/data/jobs/schemas.ts";
import { formatMs } from "#app/lib/formatting.ts";
import { CiTable, ROW_LINK } from "./ci-table";

/** One job's latest runs, with the step each failed one failed at. */
export function JobRunsList({ runs }: { runs: JobRunItem[] }) {
  return (
    <CiTable
      rows={runs}
      rowKey={(run) => `${run.traceId}/${run.jobId}`}
      empty="No runs of this job in this range."
      columns={[
        {
          header: "Run",
          cell: (run) => (
            <Link
              to="/cicd/runs/$traceId/jobs/$jobId"
              params={{ traceId: run.traceId, jobId: run.jobId }}
              className={cn("flex items-center gap-2 font-mono text-xs", ROW_LINK)}
            >
              <ConclusionIcon conclusion={run.conclusion} className="size-3.5 shrink-0" />
              {run.runId}
              {run.runAttempt > 1 && (
                <span className="text-muted-foreground">#{run.runAttempt}</span>
              )}
            </Link>
          ),
        },
        {
          header: "Branch",
          cell: (run) => (
            <span
              className="text-muted-foreground block max-w-48 truncate text-xs"
              title={run.branch}
            >
              {run.branch}
            </span>
          ),
        },
        {
          header: "Failed at",
          grow: true,
          cell: (run) => (
            <span className="block truncate" title={run.failingStep?.name}>
              {run.failingStep?.name}
            </span>
          ),
        },
        {
          header: "Duration",
          align: "end",
          cell: (run) => (
            <span className="tabular-nums">
              {run.conclusion === "skip" ? (
                <span className="text-muted-foreground">skipped</span>
              ) : (
                formatMs(run.durationMs)
              )}
            </span>
          ),
        },
        {
          header: "Queued",
          align: "end",
          cell: (run) => (
            <span className="text-muted-foreground tabular-nums">{formatMs(run.queuedMs)}</span>
          ),
        },
        {
          header: "Started",
          align: "end",
          cell: (run) => (
            <span className="text-muted-foreground text-xs tabular-nums">
              {formatRelativeTime(run.startMs)}
            </span>
          ),
        },
      ]}
    />
  );
}
