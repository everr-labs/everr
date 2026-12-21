import { ConclusionIcon } from "@everr/telemetry-explorer/runs";
import { ScrollArea } from "@everr/ui/components/scroll-area";
import { formatDuration } from "@everr/ui/lib/formatting";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { ChartColumn } from "lucide-react";
import { allJobsStepsOptions, runDetailsOptions, runJobsOptions } from "#app/data/runs/options.ts";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/runs/$traceId/jobs/$jobId",
)({
  component: JobLayout,
});

/** A job of the run: its steps on the left, the selected step's log on the right. */
function JobLayout() {
  const { traceId, jobId } = Route.useParams();
  const { data: run } = useQuery(runDetailsOptions(traceId));
  const { data: jobs = [] } = useQuery(runJobsOptions(traceId));
  const { data: stepsByJobId } = useQuery(
    allJobsStepsOptions({ traceId, jobIds: jobs.map((j) => j.jobId) }),
  );
  const job = jobs.find((j) => j.jobId === jobId);
  const steps = stepsByJobId?.[jobId] ?? [];

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="flex min-h-0 flex-col border-b lg:border-r lg:border-b-0">
        <div className="space-y-1 border-b px-3 py-2 text-xs">
          <div className="text-muted-foreground flex items-center gap-2">
            <span>{steps.length} steps</span>
            {run && job && (
              <Link
                to="/cicd/workflows/$repo/$workflowName/jobs/$jobName"
                params={{ repo: run.repo, workflowName: run.workflowName, jobName: job.name }}
                className="hover:text-foreground ml-auto flex items-center gap-1"
                title={`${job.name} over time: failures, run time, queue`}
              >
                <ChartColumn className="size-3.5" />
                History
              </Link>
            )}
          </div>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <nav aria-label="Steps" className="py-1">
            {steps.map((step) => (
              <Link
                key={step.stepNumber}
                to="/cicd/runs/$traceId/jobs/$jobId/steps/$stepNumber"
                params={{ traceId, jobId, stepNumber: step.stepNumber }}
                className="mx-1 flex h-8 items-center gap-2 rounded-md px-2 text-xs transition-colors"
                inactiveProps={{ className: "hover:bg-muted/60" }}
                activeProps={{ className: "bg-muted font-medium" }}
              >
                <ConclusionIcon conclusion={step.conclusion} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={step.name}>
                  {step.name}
                </span>
                <span className="text-muted-foreground shrink-0 tabular-nums">
                  {formatDuration(step.durationMs, "ms")}
                </span>
              </Link>
            ))}
            {steps.length === 0 && (
              <p className="text-muted-foreground px-3 py-2 text-xs">No steps</p>
            )}
          </nav>
        </ScrollArea>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-col">
        <Outlet />
      </div>
    </div>
  );
}
