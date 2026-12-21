import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { RunSummary } from "#app/components/run-detail/run-summary.tsx";
import {
  allJobsStepsOptions,
  runDetailsOptions,
  runHistoryOptions,
  runJobsOptions,
} from "#app/data/runs/options.ts";
import { runResourcePeaksOptions } from "#app/data/resource-usage/options.ts";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/runs/$traceId/",
)({
  component: RunSummaryPage,
});

function RunSummaryPage() {
  const { traceId } = Route.useParams();
  const { data: run } = useQuery(runDetailsOptions(traceId));
  const { data: jobs } = useQuery(runJobsOptions(traceId));
  const { data: stepsByJobId } = useQuery(
    allJobsStepsOptions({ traceId, jobIds: (jobs ?? []).map((j) => j.jobId) }),
  );
  // Not awaited by the loader: the summary renders first and the comparison
  // fills in when it lands.
  const { data: history } = useQuery(runHistoryOptions(traceId));
  const { data: peaks } = useQuery({
    ...runResourcePeaksOptions(run?.runId ?? ""),
    enabled: run !== undefined,
  });
  if (!run || !jobs) return null;
  return (
    <RunSummary
      run={run}
      jobs={jobs}
      stepsByJobId={stepsByJobId ?? {}}
      history={history}
      peaks={peaks}
    />
  );
}
