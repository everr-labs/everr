import { createFileRoute, redirect } from "@tanstack/react-router";
import { CiListEmpty } from "#app/components/ci/ci-table.tsx";
import { allJobsStepsOptions, runJobsOptions } from "#app/data/runs/options.ts";

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/runs/$traceId/jobs/$jobId/",
)({
  // Opening a job shows the step it failed on, or its first step.
  loader: async ({ context: { queryClient }, params }) => {
    const jobs = await queryClient.ensureQueryData(runJobsOptions(params.traceId));
    const job = jobs.find((j) => j.jobId === params.jobId);
    if (!job) return;
    const stepsByJobId = await queryClient.ensureQueryData(
      allJobsStepsOptions({ traceId: params.traceId, jobIds: jobs.map((j) => j.jobId) }),
    );
    const steps = stepsByJobId[job.jobId] ?? [];
    const step = steps.find((s) => Number(s.stepNumber) === job.firstFailingStep) ?? steps[0];
    if (!step) return;
    throw redirect({
      to: "/cicd/runs/$traceId/jobs/$jobId/steps/$stepNumber",
      params: { ...params, stepNumber: step.stepNumber },
      replace: true,
    });
  },
  component: JobDetailPage,
});

function JobDetailPage() {
  return <CiListEmpty>This job has no steps: it was skipped or never started.</CiListEmpty>;
}
