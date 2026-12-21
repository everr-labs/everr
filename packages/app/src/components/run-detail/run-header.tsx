import { ConclusionIcon } from "@everr/telemetry-explorer/runs";
import { buttonVariants } from "@everr/ui/components/button";
import { formatDuration } from "@everr/ui/lib/formatting";
import { formatRelativeTime } from "@everr/ui/lib/timestamp";
import { cn } from "@everr/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { ExternalLink, Waypoints } from "lucide-react";
import { CiHeader } from "#app/components/ci/ci-header.tsx";
import type { Job, Run, Step } from "#app/data/runs/schemas.ts";

const ACTION = cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1.5");

/** What the run came to, in one line: which job failed and at which step, or how long it took. */
function outcome(run: Run, jobs: Job[], stepsByJobId: Record<string, Step[]>) {
  const failed = jobs.filter((job) => job.conclusion === "failure");
  const duration = formatDuration(run.durationMs, "ms");
  if (failed.length > 0) {
    const first = failed[0];
    const step = stepsByJobId[first.jobId]?.find(
      (s) => Number(s.stepNumber) === first.firstFailingStep,
    );
    const others = failed.length > 1 ? ` (and ${failed.length - 1} more)` : "";
    return step ? `${first.name} failed at ${step.name}${others}` : `${first.name}${others} failed`;
  }
  switch (run.conclusion) {
    case "success":
      return `Passed in ${duration}`;
    case "cancellation":
      return `Cancelled after ${duration}`;
    case "skip":
      return "Skipped: none of its jobs ran";
    default:
      return `Finished in ${duration}`;
  }
}

export function RunHeader({
  run,
  jobs,
  stepsByJobId,
}: {
  run: Run;
  jobs: Job[];
  stepsByJobId: Record<string, Step[]>;
}) {
  return (
    <CiHeader
      back={<Link to="/cicd" aria-label="Back to CI/CD" />}
      icon={<ConclusionIcon conclusion={run.conclusion} className="size-4 shrink-0" />}
      title={
        <>
          <Link
            to="/cicd/workflows/$repo/$workflowName"
            params={{ repo: run.repo, workflowName: run.workflowName }}
            className="hover:underline"
            title={`${run.workflowName}: its jobs, failures and run time over time`}
          >
            {run.workflowName}
          </Link>
          <span className="text-muted-foreground font-mono text-sm font-normal">
            #{run.runId}
            {run.runAttempt > 1 ? ` attempt ${run.runAttempt}` : ""}
          </span>
        </>
      }
      description={<span className="font-mono text-xs">{outcome(run, jobs, stepsByJobId)}</span>}
      meta={
        <>
          <span>{run.repo}</span>
          <span className="text-foreground">{run.branch}</span>
          {run.title && (
            <span className="max-w-96 truncate" title={run.title}>
              {run.title}
            </span>
          )}
          {run.headSha && <span className="font-mono">{run.headSha.slice(0, 7)}</span>}
          {run.sender && <span>by {run.sender}</span>}
          <span title={run.timestamp}>started {formatRelativeTime(run.timestamp)}</span>
          {run.conclusion !== "skip" && (
            <span>
              <span className="text-foreground tabular-nums">
                {formatDuration(run.durationMs, "ms")}
              </span>{" "}
              start to finish
            </span>
          )}
        </>
      }
      actions={
        <>
          <Link to="/traces/$traceId" params={{ traceId: run.traceId }} className={ACTION}>
            <Waypoints className="size-3.5" />
            Trace
          </Link>
          {run.pullRequestUrls?.map((url) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer" className={ACTION}>
              <ExternalLink className="size-3.5" />
              PR #{url.split("/").pop()}
            </a>
          ))}
          {run.htmlUrl && (
            <a href={run.htmlUrl} target="_blank" rel="noopener noreferrer" className={ACTION}>
              <ExternalLink className="size-3.5" />
              GitHub
            </a>
          )}
        </>
      }
    />
  );
}

/**
 * The run's views under its header, the way an error's occurrences sit under
 * its: the summary, then each job, failed ones first.
 */
export function RunJobBar({ traceId, jobs }: { traceId: string; jobs: Job[] }) {
  const ordered = [...jobs].sort(
    (a, b) => Number(b.conclusion === "failure") - Number(a.conclusion === "failure"),
  );
  const item = "flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 transition-colors";
  return (
    <nav
      aria-label="Jobs"
      className="bg-muted/20 flex shrink-0 items-center gap-1 overflow-x-auto border-b px-3 py-1.5 text-xs"
    >
      <Link
        to="/cicd/runs/$traceId"
        params={{ traceId }}
        activeOptions={{ exact: true }}
        className={item}
        inactiveProps={{
          className: "text-muted-foreground hover:text-foreground hover:bg-muted/60",
        }}
        activeProps={{ className: "bg-muted text-foreground font-medium" }}
      >
        Summary
      </Link>
      <span className="bg-border mx-1 h-4 w-px shrink-0" />
      {ordered.map((job) => (
        <Link
          key={job.jobId}
          to="/cicd/runs/$traceId/jobs/$jobId"
          params={{ traceId, jobId: job.jobId }}
          className={item}
          inactiveProps={{
            className: "text-muted-foreground hover:text-foreground hover:bg-muted/60",
          }}
          activeProps={{ className: "bg-muted text-foreground font-medium" }}
        >
          <ConclusionIcon conclusion={job.conclusion} className="size-3.5" />
          {job.name}
          {job.conclusion !== "skip" && (
            <span className="text-muted-foreground tabular-nums">
              {formatDuration(job.durationMs, "ms")}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
