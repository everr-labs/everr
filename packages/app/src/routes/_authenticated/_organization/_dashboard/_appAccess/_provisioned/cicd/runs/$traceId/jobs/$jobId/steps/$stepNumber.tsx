import { Skeleton } from "@everr/ui/components/skeleton";
import { dataInfiniteQueryOptions } from "@everr/ui/lib/query-options";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@everr/ui/components/button";
import { cn } from "@everr/ui/lib/utils";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ScrollText } from "lucide-react";
import { useMemo, useState } from "react";
import { LogViewer } from "#app/components/run-detail/log-viewer.tsx";
import { ResourceUsagePanel } from "#app/components/run-detail/resource-usage-panel.tsx";
import { jobResourceUsageOptions } from "#app/data/resource-usage/options.ts";
import { allJobsStepsOptions, runDetailsOptions, runJobsOptions } from "#app/data/runs/options.ts";
import { getStepLogs } from "#app/data/runs/server.ts";

const LOG_PAGE_SIZE = 1000;

type PageParam = { tail: number; offset: number; limit: number };
function getAnchorLine(): number | null {
  if (typeof window === "undefined") return null;
  const match = window.location.hash.match(/^#L(\d+)$/);
  return match ? Number(match[1]) : null;
}

function getInitialPageParam(): PageParam {
  const anchor = getAnchorLine();
  if (anchor !== null) {
    const offset = Math.max(0, anchor - 1 - Math.floor(LOG_PAGE_SIZE / 2));
    return { tail: 0, offset, limit: LOG_PAGE_SIZE };
  }
  return { tail: LOG_PAGE_SIZE, offset: 0, limit: 0 };
}

function stepLogsQueryKey(traceId: string, jobName: string, stepNumber: string) {
  return ["runs", "stepLogs", traceId, jobName, stepNumber] as const;
}

export function stepLogsInfiniteOptions(traceId: string, jobName: string, stepNumber: string) {
  return dataInfiniteQueryOptions({
    queryKey: stepLogsQueryKey(traceId, jobName, stepNumber),
    queryFn: ({ pageParam }: { pageParam: PageParam }) => {
      if (pageParam.tail) {
        return getStepLogs({
          data: { traceId, jobName, stepNumber, tail: pageParam.tail },
        });
      }
      return getStepLogs({
        data: {
          traceId,
          jobName,
          stepNumber,
          offset: pageParam.offset,
          limit: pageParam.limit,
        },
      });
    },
    initialPageParam: getInitialPageParam(),
    getPreviousPageParam: (firstPage) => {
      if (!firstPage) return undefined;
      const firstOffset = firstPage.offset;
      if (firstOffset <= 0) return undefined;
      const limit = Math.min(LOG_PAGE_SIZE, firstOffset);
      return { tail: 0, offset: firstOffset - limit, limit };
    },
    getNextPageParam: (lastPage) => {
      if (!lastPage) return undefined;
      const endOffset = lastPage.offset + lastPage.logs.length;
      if (endOffset >= lastPage.totalCount) return undefined;
      const limit = Math.min(LOG_PAGE_SIZE, lastPage.totalCount - endOffset);
      return { tail: 0, offset: endOffset, limit };
    },
  });
}

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/runs/$traceId/jobs/$jobId/steps/$stepNumber",
)({
  component: StepDetailPage,
  loader: async ({ context: { queryClient }, params }) => {
    const jobs = await queryClient.ensureQueryData(runJobsOptions(params.traceId));
    const selectedJob = jobs.find((j) => j.jobId === params.jobId);
    const jobName = selectedJob?.name ?? "";

    if (jobName) {
      void queryClient.prefetchInfiniteQuery(
        stepLogsInfiniteOptions(params.traceId, jobName, params.stepNumber),
      );
    }

    void queryClient.prefetchQuery(
      jobResourceUsageOptions({
        traceId: params.traceId,
        jobId: params.jobId,
      }),
    );
  },
  pendingComponent: StepLogSkeleton,
});

function StepDetailPage() {
  const { traceId, jobId, stepNumber } = Route.useParams();
  const { data: runDetails } = useQuery(runDetailsOptions(traceId));
  const { data: jobs } = useQuery(runJobsOptions(traceId));
  const { data: stepsByJobId } = useQuery(
    allJobsStepsOptions({
      traceId,
      jobIds: (jobs ?? []).map((j) => j.jobId),
    }),
  );
  const { data: resourceUsage } = useQuery(jobResourceUsageOptions({ traceId, jobId }));

  const selectedJob = (jobs ?? []).find((j) => j.jobId === jobId);
  const jobName = selectedJob?.name ?? "";

  const [anchorLine] = useState(getAnchorLine);

  const {
    data: logsData,
    fetchPreviousPage,
    fetchNextPage,
    hasPreviousPage,
    hasNextPage,
    isFetchingPreviousPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    ...stepLogsInfiniteOptions(traceId, jobName, stepNumber),
    enabled: jobName !== "",
  });

  const allLogs = useMemo(
    () => logsData?.pages.flatMap((p) => p?.logs ?? []) ?? [],
    [logsData?.pages],
  );

  const lineOffset = logsData?.pages[0]?.offset ?? 0;

  if (!runDetails) {
    return null;
  }

  const steps = stepsByJobId?.[jobId] ?? [];
  const selectedStep = steps.find((s) => s.stepNumber === stepNumber);
  const stepName = selectedStep?.name ?? "";

  const stepWindow =
    selectedStep?.startTime && selectedStep?.endTime
      ? { startTime: selectedStep.startTime, endTime: selectedStep.endTime }
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {resourceUsage && <ResourceUsagePanel data={resourceUsage} stepWindow={stepWindow} />}
      <div className="min-h-0 flex-1">
        <LogViewer
          key={stepNumber} // Need to reset the internal state when navigating to a new step
          logs={allLogs}
          stepName={stepName}
          onLoadPrevious={hasPreviousPage ? () => void fetchPreviousPage() : undefined}
          onLoadNext={hasNextPage ? () => void fetchNextPage() : undefined}
          isLoadingPrevious={isFetchingPreviousPage}
          isLoadingNext={isFetchingNextPage}
          lineOffset={lineOffset}
          actions={
            <Link
              to="/logs"
              search={{
                traceId,
                ...logsWindow(stepWindow, allLogs),
                attributes: [
                  { source: "scope", key: "cicd.pipeline.task.run.id", op: "in", values: [jobId] },
                  {
                    source: "log",
                    key: "everr.github.workflow_job_step.number",
                    op: "in",
                    values: [stepNumber],
                  },
                ],
              }}
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "h-6 gap-1 px-2 text-xs",
              )}
              title="Search and inspect this step's log lines in the Logs explorer"
            >
              <ScrollText className="size-3" />
              Open in Logs
            </Link>
          }
          initialScrollToBottom={anchorLine === null}
        />
      </div>
    </div>
  );
}

const WINDOW_PADDING_MS = 60_000;

// The Logs page needs a time range. Cover both the step's span and the log
// lines loaded so far, because a step's lines can be stamped outside its span,
// then pad it by a minute either side.
function logsWindow(
  stepWindow: { startTime: number; endTime: number } | null,
  logs: { timestamp: string }[],
): { from?: string; to?: string } {
  // Lines come in time order, so the first and last bound the loaded ones.
  const times = [logs[0], logs.at(-1)]
    .map((l) => (l ? Date.parse(l.timestamp) : Number.NaN))
    .filter((t) => !Number.isNaN(t));
  if (stepWindow) times.push(stepWindow.startTime, stepWindow.endTime);
  if (times.length === 0) return {};
  return {
    from: new Date(Math.min(...times) - WINDOW_PADDING_MS).toISOString(),
    to: new Date(Math.max(...times) + WINDOW_PADDING_MS).toISOString(),
  };
}

function StepLogSkeleton() {
  return (
    <div className="space-y-1 p-3">
      {Array.from({ length: 20 }).map((_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- static fixed-length skeleton placeholder, no stable data
        <Skeleton key={i} className="h-4 w-full" />
      ))}
    </div>
  );
}
