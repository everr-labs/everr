import {
  DEFAULT_RUNS_HISTOGRAM_BUCKETS,
  runsHistogramOptions,
} from "@everr/telemetry-explorer/runs";
import { useTimeRange } from "@everr/telemetry-explorer/shell";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Workflow } from "lucide-react";
import { z } from "zod";
import { CiHeader, RunsStat } from "#app/components/ci/ci-header.tsx";
import {
  CiLevel,
  CiLevelSearchSchema,
  CiRunsHistogram,
  showVolumeSearch,
} from "#app/components/ci/ci-level.tsx";
import { TablePending } from "#app/components/ci/ci-table.tsx";
import { FailuresList } from "#app/components/ci/failures-list.tsx";
import { JobResourcesTable } from "#app/components/ci/job-resources.tsx";
import { CiStatsTable } from "#app/components/ci/ci-stats-tables.tsx";
import { WorkflowRunsFilters, WorkflowRunsList } from "#app/components/ci/workflow-runs-list.tsx";
import { WorkflowJobTimeline } from "#app/components/workflows/run-gantt.tsx";
import { ciOverviewOptions } from "#app/data/ci-health/options.ts";
import { failureGroupsOptions } from "#app/data/jobs/options.ts";
import { workflowJobResourcesOptions } from "#app/data/resource-usage/options.ts";
import { runsRepository } from "#app/data/runs-list/repository.ts";
import { workflowBranchesOptions, workflowRunsOptions } from "#app/data/workflows/options.ts";
import type { WorkflowScope } from "#app/data/ci-scope.ts";
import { RunResultSchema, type WorkflowRunsInput } from "#app/data/workflows/schemas.ts";

const TABS = ["jobs", "runs", "failures", "resources", "timeline"] as const;

const SearchSchema = CiLevelSearchSchema.extend({
  tab: z.enum(TABS).optional().catch(undefined),
  showVolume: showVolumeSearch,
  runsBranch: z.string().optional().catch(undefined),
  runsResult: RunResultSchema.optional().catch(undefined),
});

export const Route = createFileRoute(
  "/_authenticated/_organization/_dashboard/_appAccess/_provisioned/cicd/workflows/$repo/$workflowName",
)({
  staticData: {
    breadcrumb: (match: { params?: { workflowName?: string } }) => [
      {
        label: match.params?.workflowName
          ? decodeURIComponent(match.params.workflowName)
          : "Workflow",
      },
    ],
  },
  validateSearch: SearchSchema,
  component: WorkflowPage,
  head: ({ params }) => ({
    meta: [{ title: `Everr - ${decodeURIComponent(params.workflowName)}` }],
  }),
});

/** The workflow's runs over time, as the Runs tab's histogram reads them. */
const histogramInput = (scope: WorkflowScope) => ({
  timeRange: scope.timeRange,
  repos: [scope.repo],
  workflowNames: [scope.workflowName],
  branches: [],
  conclusions: [],
  histogramBuckets: DEFAULT_RUNS_HISTOGRAM_BUCKETS,
});

function WorkflowPage() {
  const params = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const workflowName = decodeURIComponent(params.workflowName);
  const repo = decodeURIComponent(params.repo);
  const { timeRange } = useTimeRange();
  const input = { timeRange, workflowName, repo };
  const tab = search.tab ?? "jobs";

  const { data: overview } = useQuery({
    ...ciOverviewOptions(input),
    placeholderData: keepPreviousData,
  });
  const { data: histogram = [], isPending: isHistogramPending } = useQuery({
    ...runsHistogramOptions(runsRepository, histogramInput(input)),
    enabled: search.showVolume && tab === "runs",
    placeholderData: keepPreviousData,
  });

  return (
    <CiLevel
      header={
        <CiHeader
          back={<Link to="/cicd" aria-label="Back to CI/CD" />}
          icon={<Workflow className="text-muted-foreground size-4" />}
          title={workflowName}
          description={repo}
          meta={<RunsStat runs={overview?.current.runs} />}
        />
      }
      scope={input}
      tabs={TABS}
      tab={tab}
    >
      {tab === "jobs" && <CiStatsTable scope={input} sort={search.sort} />}
      {tab === "runs" && (
        <>
          <CiRunsHistogram
            buckets={histogram}
            isPending={isHistogramPending}
            showVolume={search.showVolume}
          />
          <RunsTab
            input={{ ...input, branch: search.runsBranch, conclusion: search.runsResult }}
            onChange={({ branch, conclusion }) =>
              void navigate({
                search: (prev) => ({ ...prev, runsBranch: branch, runsResult: conclusion }),
                replace: true,
              })
            }
          />
        </>
      )}
      {tab === "failures" && <FailuresTab input={input} />}
      {tab === "resources" && <ResourcesTab input={input} />}
      {tab === "timeline" && <WorkflowJobTimeline workflowName={workflowName} repo={repo} />}
    </CiLevel>
  );
}

function RunsTab({
  input,
  onChange,
}: {
  input: WorkflowRunsInput;
  onChange: (patch: { branch?: string; conclusion?: WorkflowRunsInput["conclusion"] }) => void;
}) {
  const { data } = useQuery({ ...workflowRunsOptions(input), placeholderData: keepPreviousData });
  const { data: branches = [] } = useQuery({
    ...workflowBranchesOptions({
      timeRange: input.timeRange,
      repo: input.repo,
      workflowName: input.workflowName,
    }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <WorkflowRunsFilters
        branches={branches}
        branch={input.branch}
        conclusion={input.conclusion}
        onChange={onChange}
      />
      {data ? <WorkflowRunsList runs={data} /> : <TablePending />}
    </>
  );
}

function ResourcesTab({ input }: { input: WorkflowScope }) {
  const { data } = useQuery({
    ...workflowJobResourcesOptions(input),
    placeholderData: keepPreviousData,
  });
  return <JobResourcesTable jobs={data} repo={input.repo} workflowName={input.workflowName} />;
}

function FailuresTab({ input }: { input: WorkflowScope }) {
  const { data } = useQuery({ ...failureGroupsOptions(input), placeholderData: keepPreviousData });
  if (!data) return <TablePending />;
  return <FailuresList groups={data} />;
}
