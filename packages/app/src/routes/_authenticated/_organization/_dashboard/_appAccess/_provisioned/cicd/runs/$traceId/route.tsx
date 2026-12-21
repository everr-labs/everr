import { Skeleton } from "@everr/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, type ErrorComponentProps, Link, Outlet } from "@tanstack/react-router";
import { CiHeader } from "#app/components/ci/ci-header.tsx";
import { CiListEmpty } from "#app/components/ci/ci-table.tsx";
import { RunHeader, RunJobBar } from "#app/components/run-detail/run-header.tsx";
import { allJobsStepsOptions, runDetailsOptions, runJobsOptions } from "#app/data/runs/options.ts";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/runs/$traceId",
)({
  staticData: {
    breadcrumb: (match: { loaderData?: { workflowName?: string } }) =>
      match.loaderData?.workflowName ?? "Run Details",
    hideTimeRangePicker: true,
  },
  loader: async ({ context: { queryClient }, params }) => {
    const [runDetails, jobs] = await Promise.all([
      queryClient.ensureQueryData(runDetailsOptions(params.traceId)),
      queryClient.ensureQueryData(runJobsOptions(params.traceId)),
    ]);

    await queryClient.prefetchQuery(
      allJobsStepsOptions({
        traceId: params.traceId,
        jobIds: jobs.map((j) => j.jobId),
      }),
    );

    return { traceId: params.traceId, workflowName: runDetails?.workflowName };
  },
  head: () => ({
    meta: [{ title: "Everr - Run Details" }],
  }),
  component: RunDetailLayout,
  pendingComponent: RunDetailSkeleton,
  errorComponent: RunDetailError,
});

function RunDetailLayout() {
  const { traceId } = Route.useParams();
  const { data: run } = useQuery(runDetailsOptions(traceId));
  const { data: jobs = [] } = useQuery(runJobsOptions(traceId));
  const { data: stepsByJobId = {} } = useQuery(
    allJobsStepsOptions({ traceId, jobIds: jobs.map((job) => job.jobId) }),
  );

  if (!run) {
    return (
      <RunMessage title="Run not found">
        It may not have finished yet: a run shows up here once GitHub reports it complete.
      </RunMessage>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <RunHeader run={run} jobs={jobs} stepsByJobId={stepsByJobId} />
      <RunJobBar traceId={traceId} jobs={jobs} />
      <div className="flex min-h-0 flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  );
}

function RunMessage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CiHeader back={<Link to="/cicd" aria-label="Back to CI/CD" />} title={title} />
      <CiListEmpty>{children}</CiListEmpty>
    </div>
  );
}

// The shape of the loaded page: the header, the job bar, then the summary.
function RunDetailSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b px-4 py-3">
        <Skeleton className="h-5 w-64 max-w-full" />
        <Skeleton className="mt-2 h-4 w-96 max-w-full" />
        <Skeleton className="mt-4 h-3 w-[32rem] max-w-full" />
      </div>
      <div className="border-b px-4 py-2">
        <Skeleton className="h-5 w-72 max-w-full" />
      </div>
      <div className="mx-auto w-full max-w-6xl px-4 pt-5">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="mt-3 h-48 w-full" />
      </div>
    </div>
  );
}

function RunDetailError({ error }: ErrorComponentProps) {
  return (
    <RunMessage title="Failed to load the run">
      {error instanceof Error ? error.message : String(error)}
    </RunMessage>
  );
}
