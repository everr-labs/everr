import { formatRelativeTime } from "@everr/ui/lib/timestamp";
import { cn } from "@everr/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import type { FailureGroup } from "#app/data/jobs/schemas.ts";
import { CiTable, ROW_LINK } from "./ci-table";
import { failedAtLink } from "./failed-at-link";

/**
 * Failures grouped by job and the step GitHub marked as failed, most frequent
 * first. A row opens the latest failure's step log.
 */
export function FailuresList({
  groups,
  showJob = true,
}: {
  groups: FailureGroup[];
  /** Name the job on each row; off when the list is one job's. */
  showJob?: boolean;
}) {
  return (
    <CiTable
      rows={groups}
      rowKey={(group) => `${group.jobName}/${group.latest.traceId}/${group.latest.jobId}`}
      empty="No failures in this range."
      columns={[
        {
          header: "Failed at",
          grow: true,
          cell: (group) => (
            <Link
              {...failedAtLink(group.latest.traceId, group.latest)}
              className={cn("flex min-w-0 items-baseline gap-2", ROW_LINK)}
              title={`Opens the latest failure, run #${group.latest.runId}`}
            >
              {showJob && <span className="shrink-0 font-medium">{group.jobName}</span>}
              <span
                className={cn(
                  "min-w-0 truncate",
                  group.stepName ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {group.stepName ?? "No step marked as failed"}
              </span>
            </Link>
          ),
        },
        {
          header: "Branches",
          cell: (group) => (
            <span
              className="text-muted-foreground block max-w-48 truncate text-xs"
              title={group.branches.join(", ")}
            >
              {group.branches.join(", ")}
            </span>
          ),
        },
        {
          header: "Failures",
          align: "end",
          cell: (group) => <span className="tabular-nums">{group.count}</span>,
        },
        {
          header: "Last seen",
          align: "end",
          cell: (group) => (
            <span
              className="text-muted-foreground text-xs tabular-nums"
              title={`First seen ${formatRelativeTime(group.firstSeenMs)}`}
            >
              {formatRelativeTime(group.lastSeenMs)}
            </span>
          ),
        },
      ]}
    />
  );
}
