import { cn } from "@everr/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import type { RunFailedAt } from "#app/data/jobs/schemas.ts";
import { NESTED_LINK } from "./ci-table";

type FailedAtTarget = Pick<RunFailedAt, "jobId" | "stepNumber">;

/** Where a link to a failure goes: the failed step, or the failed job when GitHub marked no step. */
export function failedAtLink(traceId: string, { jobId, stepNumber }: FailedAtTarget) {
  return stepNumber
    ? {
        to: "/cicd/runs/$traceId/jobs/$jobId/steps/$stepNumber" as const,
        params: { traceId, jobId, stepNumber },
      }
    : { to: "/cicd/runs/$traceId/jobs/$jobId" as const, params: { traceId, jobId } };
}

/** Where a run failed, as a link inside a `ROW_LINK` row. */
export function FailedAtLink({
  traceId,
  failedAt,
  className,
}: {
  traceId: string;
  failedAt: RunFailedAt;
  className?: string;
}) {
  const label = failedAt.stepName ? `${failedAt.jobName} › ${failedAt.stepName}` : failedAt.jobName;
  return (
    <Link
      {...failedAtLink(traceId, failedAt)}
      className={cn(NESTED_LINK, "truncate", className)}
      title={label}
    >
      {label}
    </Link>
  );
}
