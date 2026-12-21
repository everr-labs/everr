import { cn } from "@everr/ui/lib/utils";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowDown, ChevronRight } from "lucide-react";
import { ciStatsOptions } from "#app/data/ci-health/options.ts";
import type { CiStatKey, CiStatsRow } from "#app/data/ci-health/schemas.ts";
import type { CiScope } from "#app/data/ci-scope.ts";
import { useToggleSort } from "./ci-level";
import { CiListEmpty, CiTable, ROW_LINK, TablePending } from "./ci-table";
import { Delta, METRICS, StatValue } from "./ci-stats";
import { ResultStrip } from "./result-strip";

const COLUMNS: { stat: CiStatKey; label: string }[] = [
  { stat: "runs", label: "Runs" },
  ...METRICS.map(({ stat, label }) => ({ stat, label })),
];

/** What the level under each scope lists, and what to call it. */
function levelOf(scope: CiScope) {
  if (scope.jobName)
    return { label: "Step", noun: "step", empty: "No steps ran in this time range." };
  if (scope.workflowName)
    return { label: "Job", noun: "job", empty: "No jobs ran in this time range." };
  return { label: "Workflow", noun: "workflow", empty: "No runs in this time range." };
}

/**
 * The level under a scope, one row each (the workflows of all CI, the jobs of
 * a workflow, the steps of a job), with the same numbers as the tiles above.
 * The server ranks the rows by `sort` and sends them a page at a time. A row
 * opens its own level; steps are the lowest, so theirs don't.
 */
export function CiStatsTable({ scope, sort }: { scope: CiScope; sort: CiStatKey | undefined }) {
  const onSort = useToggleSort(sort);
  const { data, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery({
    ...ciStatsOptions(scope, sort),
    placeholderData: keepPreviousData,
  });
  const level = levelOf(scope);
  // A step is re-run only with its job, so its re-run rate is the job's.
  const columns = scope.jobName ? COLUMNS.filter(({ stat }) => stat !== "rerunRate") : COLUMNS;
  if (!data) return <TablePending />;
  const rows = data.pages.flatMap((page) => page.rows);
  const first = data.pages.at(0);
  const total = first?.total ?? 0;
  const repos = first?.repos ?? 0;
  if (total === 0) return <CiListEmpty>{level.empty}</CiListEmpty>;
  return (
    <>
      <CiTable
        rows={rows}
        rowKey={(row) => `${row.repo}/${row.workflowName}/${row.name}`}
        rowHeight="h-12"
        empty={null}
        columns={[
          {
            header: level.label,
            grow: true,
            cell: (row) => <RowName row={row} scope={scope} repos={repos} />,
          },
          ...columns.map(({ stat, label }) => ({
            header: (
              <button
                type="button"
                onClick={() => onSort(stat)}
                aria-pressed={sort === stat}
                title="Sort, worst first"
                className={cn(
                  "hover:text-foreground inline-flex items-center gap-1",
                  sort === stat && "text-foreground",
                )}
              >
                {sort === stat && <ArrowDown className="size-3" />}
                {label}
              </button>
            ),
            align: "end" as const,
            cell: (row: CiStatsRow) => (
              // The change sits under its number, so the numbers line up down the column.
              <span className="flex flex-col items-end tabular-nums">
                <StatValue stat={stat} stats={row.current} />
                <Delta
                  stat={stat}
                  current={row.current}
                  previous={row.previous}
                  className="text-[11px] leading-none"
                />
              </span>
            ),
          })),
          {
            header: "Last runs",
            cell: (row) => row.recent.length > 0 && <ResultStrip results={row.recent} />,
          },
          {
            header: "",
            cell: () => (
              <ChevronRight
                className={cn(
                  "text-muted-foreground size-4 opacity-0 transition-opacity",
                  !scope.jobName && "group-hover:opacity-100",
                )}
              />
            ),
          },
        ]}
      />
      {hasNextPage && (
        <div className="text-muted-foreground flex h-10 items-center justify-center gap-2 text-xs">
          Showing {rows.length.toLocaleString()} of {total.toLocaleString()} {level.noun}s
          <button
            type="button"
            onClick={() => void fetchNextPage()}
            disabled={isFetchingNextPage}
            className="text-foreground hover:underline disabled:opacity-50"
          >
            {isFetchingNextPage ? "Loading…" : "Show more"}
          </button>
        </div>
      )}
    </>
  );
}

/** A row's name, linking to its page; a workflow's repository shows when there is more than one. */
function RowName({ row, scope, repos }: { row: CiStatsRow; scope: CiScope; repos: number }) {
  const link = cn("block truncate", ROW_LINK);
  if (scope.jobName) {
    return (
      <span className="block truncate" title={row.name}>
        {row.name}
      </span>
    );
  }
  if (scope.workflowName) {
    return (
      <Link
        to="/cicd/workflows/$repo/$workflowName/jobs/$jobName"
        params={{ repo: row.repo, workflowName: row.workflowName, jobName: row.name }}
        search={true}
        className={link}
        title={row.name}
      >
        {row.name}
      </Link>
    );
  }
  return (
    <Link
      to="/cicd/workflows/$repo/$workflowName"
      params={{ repo: row.repo, workflowName: row.workflowName }}
      search={true}
      className={link}
    >
      {repos > 1 && <span className="text-muted-foreground">{row.repo} / </span>}
      {row.workflowName}
    </Link>
  );
}
