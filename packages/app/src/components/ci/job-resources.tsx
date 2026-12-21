import { Meter } from "@everr/ui/components/meter";
import { cn } from "@everr/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { Cpu, MemoryStick } from "lucide-react";
import type { JobResources, PeakSpread } from "#app/data/resource-usage/schemas.ts";
import { formatBytes, formatPercent } from "#app/lib/formatting.ts";
import { CiTable, ROW_LINK, TablePending } from "./ci-table";

/** A peak's bar and numbers, the same width on every row. */
const PEAK = "w-40";

/**
 * Memory or disk this close to the runner's limit is where a job starts to
 * fail. CPU isn't flagged: builds use every core they get.
 */
export const NEAR_LIMIT = 0.9;

const pct = (share: number) => formatPercent(share * 100);

/**
 * The job's runner: its type when Everr knows its price, else its labels, and under it its measured size,
 * its cores and memory each behind an icon.
 */
function Runner({ job }: { job: JobResources }) {
  const { cores, memoryBytes } = job;
  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-foreground" title={job.labels || undefined}>
        {job.runner || job.labels || "-"}
      </span>
      {(!!cores || !!memoryBytes) && <RunnerSize cores={cores} memoryBytes={memoryBytes} />}
    </span>
  );
}

/** A runner's cores and memory, each behind an icon. */
function RunnerSize({ cores, memoryBytes }: Pick<JobResources, "cores" | "memoryBytes">) {
  return (
    <span className="flex items-center gap-3 text-xs tabular-nums">
      {!!cores && (
        <span
          className="flex items-center gap-1"
          title={`${cores} ${cores === 1 ? "core" : "cores"}`}
        >
          <Cpu className="size-3.5" aria-hidden />
          {cores}
          <span className="sr-only">{cores === 1 ? "core" : "cores"}</span>
        </span>
      )}
      {!!memoryBytes && (
        <span className="flex items-center gap-1" title={`${formatBytes(memoryBytes)} of memory`}>
          <MemoryStick className="size-3.5" aria-hidden />
          {formatBytes(memoryBytes)}
          <span className="sr-only">memory</span>
        </span>
      )}
    </span>
  );
}

/**
 * A job's peak use of one resource: a bar to the typical run's peak over a
 * fainter one to the highest, and the numbers beside it.
 */
function Peak({ spread, flag = true }: { spread: PeakSpread | null; flag?: boolean }) {
  if (!spread) return <span className="text-muted-foreground">-</span>;
  const near = flag && spread.max >= NEAR_LIMIT;
  return (
    <span
      className={cn("ml-auto flex items-center gap-3", PEAK)}
      title={`Typical run peaked at ${pct(spread.median)}, the highest at ${pct(spread.max)}`}
    >
      <Meter
        className="flex-1"
        layers={[
          { pct: spread.max * 100, tone: "ghost" },
          { pct: spread.median * 100, tone: near ? "warning" : "neutral" },
        ]}
      />
      <span className="flex w-16 flex-col items-end tabular-nums whitespace-nowrap">
        <span>{pct(spread.median)}</span>
        <span
          className={cn(
            "text-[11px] leading-none",
            near ? "text-warning" : "text-muted-foreground",
          )}
        >
          max {pct(spread.max)}
        </span>
      </span>
    </span>
  );
}

/**
 * Each job's runner and how much of it the job used: the typical run's peak
 * CPU, memory and disk, and the highest. Every job has a runner type; only
 * jobs that run the Everr action report their use.
 */
export function JobResourcesTable({
  jobs,
  repo,
  workflowName,
}: {
  jobs: JobResources[] | undefined;
  repo: string;
  workflowName: string;
}) {
  if (!jobs) return <TablePending />;
  const measured = jobs.some((job) => job.measured > 0);
  return (
    <>
      {!measured && jobs.length > 0 && (
        <p className="text-muted-foreground border-b px-4 py-2 text-xs">
          No job reported its CPU, memory and disk use in this time range. Jobs report them when
          they run{" "}
          <a
            href="https://everr.dev/docs/ci-insights/resource-monitoring"
            target="_blank"
            rel="noreferrer"
            className="text-foreground underline underline-offset-2"
          >
            the Everr action
          </a>
          .
        </p>
      )}
      <CiTable
        rows={jobs}
        rowKey={(job) => job.jobName}
        rowHeight="h-12"
        empty="No job ran in this time range."
        columns={[
          {
            header: "Job",
            grow: true,
            cell: (job) => (
              <Link
                to="/cicd/workflows/$repo/$workflowName/jobs/$jobName"
                params={{ repo, workflowName, jobName: job.jobName }}
                search={true}
                className={cn("block truncate", ROW_LINK)}
                title={job.jobName}
              >
                {job.jobName}
              </Link>
            ),
          },
          {
            header: "Runner",
            cell: (job) => (
              <span className="text-muted-foreground">
                <Runner job={job} />
              </span>
            ),
          },
          {
            header: "Measured",
            align: "end",
            cell: (job) => (
              <span className="text-muted-foreground tabular-nums">
                {job.measured} of {job.runs}
              </span>
            ),
          },
          {
            header: "Peak CPU",
            align: "end",
            cell: (job) => <Peak spread={job.cpu} flag={false} />,
          },
          { header: "Peak memory", align: "end", cell: (job) => <Peak spread={job.memory} /> },
          { header: "Peak disk", align: "end", cell: (job) => <Peak spread={job.disk} /> },
        ]}
      />
    </>
  );
}
