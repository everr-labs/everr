import { DEFAULT_RUNS_HISTOGRAM_BUCKETS } from "@everr/telemetry-explorer/runs";
import { useTimeRange } from "@everr/telemetry-explorer/shell";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { CiHeader, RunsStat } from "#app/components/ci/ci-header.tsx";
import {
  CiLevel,
  CiLevelSearchSchema,
  CiRunsHistogram,
  showVolumeSearch,
} from "#app/components/ci/ci-level.tsx";
import { TablePending } from "#app/components/ci/ci-table.tsx";
import { CiStatsTable } from "#app/components/ci/ci-stats-tables.tsx";
import { FailuresList } from "#app/components/ci/failures-list.tsx";
import { JobRunsList } from "#app/components/ci/job-runs-list.tsx";
import { ciOverviewOptions } from "#app/data/ci-health/options.ts";
import {
  failureGroupsOptions,
  jobHistogramOptions,
  jobRecentRunsOptions,
} from "#app/data/jobs/options.ts";
import type { JobScope } from "#app/data/ci-scope.ts";

const TABS = ["steps", "runs", "failures"] as const;

const SearchSchema = CiLevelSearchSchema.extend({
  tab: z.enum(TABS).optional().catch(undefined),
  showVolume: showVolumeSearch,
});

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/workflows/$repo/$workflowName_/jobs/$jobName",
)({
  staticData: {
    breadcrumb: (match: {
      params?: { repo?: string; workflowName?: string; jobName?: string };
    }) => [
      {
        label: match.params?.workflowName
          ? decodeURIComponent(match.params.workflowName)
          : "Workflow",
        link:
          match.params?.repo && match.params.workflowName ? (
            <Link
              to="/cicd/workflows/$repo/$workflowName"
              params={{ repo: match.params.repo, workflowName: match.params.workflowName }}
            />
          ) : undefined,
      },
      { label: match.params?.jobName ? decodeURIComponent(match.params.jobName) : "Job" },
    ],
  },
  validateSearch: SearchSchema,
  component: JobPage,
  head: ({ params }) => ({
    meta: [{ title: `Everr - ${decodeURIComponent(params.jobName)}` }],
  }),
});

function JobPage() {
  const params = Route.useParams();
  const search = Route.useSearch();
  const { timeRange } = useTimeRange();
  const input: JobScope = {
    timeRange,
    repo: decodeURIComponent(params.repo),
    workflowName: decodeURIComponent(params.workflowName),
    jobName: decodeURIComponent(params.jobName),
  };
  const tab = search.tab ?? "steps";

  const { data: overview } = useQuery({
    ...ciOverviewOptions(input),
    placeholderData: keepPreviousData,
  });
  const { data: histogram = [], isPending: isHistogramPending } = useQuery({
    ...jobHistogramOptions({ ...input, histogramBuckets: DEFAULT_RUNS_HISTOGRAM_BUCKETS }),
    enabled: search.showVolume && tab === "runs",
    placeholderData: keepPreviousData,
  });

  return (
    <CiLevel
      header={
        <CiHeader
          back={
            <Link
              to="/cicd/workflows/$repo/$workflowName"
              params={{ repo: params.repo, workflowName: params.workflowName }}
              search={{ from: search.from, to: search.to }}
              aria-label={`Back to ${input.workflowName}`}
            />
          }
          title={input.jobName}
          description={`${input.repo} · ${input.workflowName}`}
          meta={<RunsStat runs={overview?.current.runs} />}
        />
      }
      scope={input}
      tabs={TABS}
      tab={tab}
    >
      {tab === "steps" && <CiStatsTable scope={input} sort={search.sort} />}
      {tab === "runs" && (
        <>
          <CiRunsHistogram
            buckets={histogram}
            isPending={isHistogramPending}
            showVolume={search.showVolume}
          />
          <RunsTab input={input} />
        </>
      )}
      {tab === "failures" && <FailuresTab input={input} />}
    </CiLevel>
  );
}

function RunsTab({ input }: { input: JobScope }) {
  const { data } = useQuery({ ...jobRecentRunsOptions(input), placeholderData: keepPreviousData });
  if (!data) return <TablePending />;
  return <JobRunsList runs={data} />;
}

function FailuresTab({ input }: { input: JobScope }) {
  const { data } = useQuery({ ...failureGroupsOptions(input), placeholderData: keepPreviousData });
  if (!data) return <TablePending />;
  return <FailuresList groups={data} showJob={false} />;
}
