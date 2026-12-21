import { ConclusionIcon } from "@everr/telemetry-explorer/runs";
import { buttonVariants } from "@everr/ui/components/button";
import { DetailSection } from "@everr/ui/components/detail-section";
import { ScrollArea } from "@everr/ui/components/scroll-area";
import { Skeleton } from "@everr/ui/components/skeleton";
import { formatRelativeTime } from "@everr/ui/lib/timestamp";
import { cn } from "@everr/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChartColumn } from "lucide-react";
import type { ReactNode } from "react";
import { CiTable, ROW_LINK } from "#app/components/ci/ci-table.tsx";
import { NEAR_LIMIT } from "#app/components/ci/job-resources.tsx";
import { formatMs, formatPercent } from "#app/lib/formatting.ts";
import { JobTimeline } from "#app/components/ci/job-timeline.tsx";
import { resultBar } from "#app/components/ci/result-strip.tsx";
import type { JobResourcePeak } from "#app/data/resource-usage/schemas.ts";
import type { RunSummary, Job, Run, RunHistory, Step } from "#app/data/runs/schemas.ts";
import { stepLogsTailOptions } from "#app/data/runs/options.ts";
import { getMarkerClass, parseGitHubMarker } from "#app/lib/log-parser.ts";
import { Ansi } from "./log-viewer";
import {
  compareUrl,
  type FailureVerdict,
  failureVerdict,
  isLongQueue,
  isSlow,
  jobFindings,
  jobRuns,
  usualDurationMs,
  usualQueuedMs,
  usualRunDurationMs,
} from "./run-verdict";

/** How many of a failing step's last log lines the summary shows. */
const EXCERPT_LINES = 12;
/** The excerpt's box: tall enough for its lines. */
const EXCERPT_BOX = "bg-muted/30 h-64 w-full rounded-md border";
/** How many failed jobs get a section; the rest are in the jobs list. */
const MAX_FAILURE_SECTIONS = 3;

/** The step GitHub marked as failed in a job, when it marked one. */
const failedStep = (job: Job, steps: Step[]) =>
  steps.find((s) => Number(s.stepNumber) === job.firstFailingStep);

/** The log excerpt a failure section shows: the last lines of the step the job failed at. */
const excerptOptions = (traceId: string, jobId: string, stepNumber: string) =>
  stepLogsTailOptions({ traceId, jobId, stepNumber, tail: EXCERPT_LINES });

/**
 * The failed jobs that get a section, first ones first, each with the step it
 * failed at.
 */
function failureSections(jobs: Job[], stepsByJobId: Record<string, Step[]>) {
  return jobs
    .filter((job) => job.conclusion === "failure")
    .slice(0, MAX_FAILURE_SECTIONS)
    .map((job) => ({ job, step: failedStep(job, stepsByJobId[job.jobId] ?? []) }));
}

/** "the last run" or "the last 8 runs". */
const lastRuns = (count: number) => (count === 1 ? "the last run" : `the last ${count} runs`);
const TEXT_LINK =
  "text-foreground underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground";

function RunMention({ run }: { run: RunSummary }) {
  return (
    <>
      <Link
        to="/cicd/runs/$traceId"
        params={{ traceId: run.traceId }}
        className={cn(TEXT_LINK, "font-mono")}
      >
        #{run.runId}
      </Link>
      {run.title ? <> “{run.title}”</> : null}, {formatRelativeTime(run.startMs)}
    </>
  );
}

function ExternalTextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
      {children} ↗
    </a>
  );
}

/** The last lines the failing step printed, errors in red. */
function FailureExcerpt({
  traceId,
  jobId,
  stepNumber,
}: {
  traceId: string;
  jobId: string;
  stepNumber: string;
}) {
  const { data, isPending } = useQuery(excerptOptions(traceId, jobId, stepNumber));
  // The excerpt has a fixed height in every state, so it never pushes the page down.
  if (isPending) return <Skeleton className={cn(EXCERPT_BOX, "border-0")} />;
  const lines = (data?.logs ?? []).flatMap((log) => {
    const marker = parseGitHubMarker(log.body);
    if (marker?.type === "endgroup") return [];
    const body = marker && marker.type !== "command" ? (marker.message ?? "") : log.body;
    return body.trim() === "" ? [] : [{ body, type: marker?.type }];
  });
  if (lines.length === 0) {
    return (
      <p
        className={cn(
          EXCERPT_BOX,
          "text-muted-foreground flex items-center justify-center text-xs",
        )}
      >
        The step printed no log lines.
      </p>
    );
  }
  return (
    <pre className={cn(EXCERPT_BOX, "overflow-auto px-3 py-2 font-mono text-xs leading-relaxed")}>
      {lines.map((line, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- Log lines are a fixed excerpt and can repeat.
        <div key={i} className={cn("whitespace-pre-wrap", getMarkerClass(line.type))}>
          <Ansi useClasses linkify>
            {line.body}
          </Ansi>
        </div>
      ))}
    </pre>
  );
}

function Lead({ tone, children }: { tone: "bad" | "warn" | "plain"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "font-medium",
        tone === "bad" ? "text-destructive" : tone === "warn" ? "text-warning" : "text-foreground",
      )}
    >
      {children}.
    </span>
  );
}

/** Why a run has nothing to compare with. */
const NO_HISTORY =
  "No comparison: this run was collected before Everr recorded the repository's default branch.";

/** Whether this failure is new, ongoing or on and off, against the earlier runs. */
function VerdictLine({
  verdict,
  run,
  job,
  step,
  branch,
}: {
  verdict: FailureVerdict;
  run: Run;
  job: Job;
  /** The step it failed at, when GitHub marked one. */
  step: string | undefined;
  branch: string;
}) {
  const how = step ? `at ${step}` : "with no failed step";
  switch (verdict.kind) {
    case "new": {
      const url = verdict.lastPassing && compareUrl(run, verdict.lastPassing.headSha, run.headSha);
      return (
        <p>
          <Lead tone="bad">New failure</Lead> {job.name} did not fail {how} in{" "}
          {lastRuns(verdict.finishedRuns)} on {branch}.
          {verdict.lastPassing && (
            <>
              {" "}
              Last pass: <RunMention run={verdict.lastPassing} />.
            </>
          )}
          {url && (
            <>
              {" "}
              <ExternalTextLink href={url}>Changes since then</ExternalTextLink>
            </>
          )}
        </p>
      );
    }
    case "ongoing": {
      const url =
        verdict.lastPassing &&
        compareUrl(run, verdict.lastPassing.headSha, verdict.firstFailing.headSha);
      return (
        <p>
          <Lead tone="warn">Already failing on {branch}</Lead> {job.name} also failed {how} in{" "}
          {verdict.failedRuns === 1 ? "the run" : `the ${verdict.failedRuns} runs`} before this one,
          since <RunMention run={verdict.firstFailing} />.
          {url && (
            <>
              {" "}
              <ExternalTextLink href={url}>
                Changes from its last pass to its first failure
              </ExternalTextLink>
            </>
          )}
        </p>
      );
    }
    case "intermittent":
      return (
        <p>
          <Lead tone="warn">Fails on and off</Lead> {job.name} failed {how} in {verdict.failures} of{" "}
          {lastRuns(verdict.finishedRuns)} on {branch}, but not in the run before this one.
        </p>
      );
    case "unknown":
      return (
        <p>
          <Lead tone="plain">Nothing to compare with</Lead> {job.name} has no earlier runs on{" "}
          {branch} in the last 30 days.
        </p>
      );
  }
}

function FailureSection({
  run,
  job,
  step,
  history,
}: {
  run: Run;
  job: Job;
  /** The step GitHub marked as failed. Without one (the job failed before or between steps) there is no step log to show. */
  step: Step | undefined;
  history: RunHistory | null | undefined;
}) {
  const stepNumber = step?.stepNumber;
  return (
    <DetailSection
      title={`${job.name} failed`}
      description={step && <span>at {step.name}</span>}
      actions={
        stepNumber && (
          <Link
            to="/cicd/runs/$traceId/jobs/$jobId/steps/$stepNumber"
            params={{ traceId: run.traceId, jobId: job.jobId, stepNumber }}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Full log
          </Link>
        )
      }
    >
      <div className="space-y-3 text-sm">
        {stepNumber && (
          <FailureExcerpt traceId={run.traceId} jobId={job.jobId} stepNumber={stepNumber} />
        )}
        <div className="text-muted-foreground">
          {history === undefined ? (
            <Skeleton className="h-5 w-96 max-w-full" />
          ) : history ? (
            <VerdictLine
              verdict={failureVerdict(history, job.name, step?.name)}
              run={run}
              job={job}
              step={step?.name}
              branch={history.branch}
            />
          ) : (
            <p>{NO_HISTORY}</p>
          )}
        </div>
      </div>
    </DetailSection>
  );
}

/** For a run that did not fail: its time against the usual, and what was slow. */
function RunTimeSection({
  run,
  jobs,
  history,
}: {
  run: Run;
  jobs: Job[];
  history: RunHistory | null | undefined;
}) {
  if (run.conclusion === "skip") return null;
  const usual = history ? usualRunDurationMs(history) : undefined;
  const findings = history ? jobFindings(jobs, history) : [];
  return (
    <DetailSection
      title="Run time"
      description={
        <>
          <span>
            <span className="text-foreground tabular-nums">{formatMs(run.durationMs)}</span> start
            to finish
          </span>
          {usual !== undefined && (
            <span>
              usually <span className="text-foreground tabular-nums">{formatMs(usual)}</span> on{" "}
              {history?.branch}
            </span>
          )}
        </>
      }
    >
      <div className="text-muted-foreground space-y-1 text-sm">
        {history === undefined ? (
          <Skeleton className="h-5 w-80" />
        ) : history === null ? (
          <p>{NO_HISTORY}</p>
        ) : history.runs.length === 0 ? (
          <p>No earlier runs on {history.branch} in the last 30 days.</p>
        ) : isSlow(run.durationMs, usual) ? (
          <p>
            <Lead tone="warn">{formatMs(run.durationMs - usual)} slower than usual</Lead>
          </p>
        ) : findings.length === 0 ? (
          <p>In line with {lastRuns(history.runs.length)}.</p>
        ) : null}
        {findings.map(({ job, slowerBy, queued }) => (
          <p key={job.jobId}>
            <span className="text-foreground">{job.name}</span>
            {slowerBy && (
              <>
                {" "}
                took {formatMs(job.durationMs)}, usually {formatMs(slowerBy.usualMs)}
              </>
            )}
            {slowerBy && queued && ", and"}
            {queued && (
              <>
                {" "}
                waited {formatMs(job.queuedMs ?? 0)} for a runner, usually{" "}
                {formatMs(queued.usualMs)}
              </>
            )}
            .
          </p>
        ))}
      </div>
    </DetailSection>
  );
}

/** A job's earlier results, oldest to newest, then this run outlined. */
function HistoryStrip({ job, history }: { job: Job; history: RunHistory }) {
  const byTrace = new Map(history.runs.map((run) => [run.traceId, run]));
  return (
    <div className="relative z-10 flex items-center gap-[2px]" data-history={job.name}>
      {jobRuns(history, job.name)
        .slice()
        .reverse()
        .map((jobRun) => {
          const run = byTrace.get(jobRun.traceId);
          return (
            <Link
              key={jobRun.traceId}
              to="/cicd/runs/$traceId"
              params={{ traceId: jobRun.traceId }}
              title={[
                run ? `#${run.runId}` : undefined,
                jobRun.conclusion,
                formatMs(jobRun.durationMs),
                run ? formatRelativeTime(run.startMs) : undefined,
                run?.title,
              ]
                .filter(Boolean)
                .join(" · ")}
              className={cn(resultBar(jobRun.conclusion), "hover:opacity-70")}
            />
          );
        })}
      <span
        title="This run"
        className={cn(
          resultBar(job.conclusion),
          "ring-foreground ring-offset-background ml-1 h-4 w-1.5 ring-1 ring-offset-1",
        )}
      />
    </div>
  );
}

const RESOURCES = [
  { key: "cpu", label: "CPU", short: "CPU" },
  { key: "memory", label: "Memory", short: "Mem" },
  { key: "disk", label: "Disk", short: "Disk" },
] as const;

function ResourceCell({
  value,
  label,
  flag,
}: {
  value: number | null | undefined;
  label: string;
  flag: boolean;
}) {
  if (value === null || value === undefined) {
    return <span className="text-muted-foreground">-</span>;
  }
  const percent = formatPercent(value * 100);
  return (
    <span
      className={cn(
        "tabular-nums",
        flag && value >= NEAR_LIMIT ? "text-warning" : "text-muted-foreground",
      )}
      title={`${label} peaked at ${percent} of the runner`}
    >
      {percent}
    </span>
  );
}

function JobsSection({
  run,
  jobs,
  history,
  peaks,
}: {
  run: Run;
  jobs: Job[];
  history: RunHistory | null | undefined;
  /** Peak resource use by job id; jobs without the Everr action are missing. */
  peaks: Record<string, JobResourcePeak> | undefined;
}) {
  // Only show the resource columns when some job reported its usage.
  const showResources = peaks !== undefined && Object.keys(peaks).length > 0;
  const rows = [...jobs].sort(
    (a, b) => Number(b.conclusion === "failure") - Number(a.conclusion === "failure"),
  );
  return (
    <DetailSection
      title="Jobs"
      description={
        <span>
          {jobs.length} {jobs.length === 1 ? "job" : "jobs"}
          {history?.runs.length
            ? `, each against ${lastRuns(history.runs.length)} on ${history.branch}`
            : history === null
              ? ". No earlier runs to compare with: this run was collected before Everr recorded the repository's default branch"
              : ""}
        </span>
      }
    >
      <div className="overflow-hidden rounded-md border">
        <CiTable
          rows={rows}
          rowKey={(job) => job.jobId}
          empty={null}
          scrollable
          columns={[
            {
              header: "Job",
              grow: true,
              cell: (job) => (
                <Link
                  to="/cicd/runs/$traceId/jobs/$jobId"
                  params={{ traceId: run.traceId, jobId: job.jobId }}
                  className={cn("flex min-w-0 items-center gap-2", ROW_LINK)}
                >
                  <ConclusionIcon conclusion={job.conclusion} className="size-3.5 shrink-0" />
                  <span className="truncate">{job.name}</span>
                </Link>
              ),
            },
            {
              header: "This run",
              align: "end",
              cell: (job) => {
                const skipped = job.conclusion === "skip";
                return (
                  <span
                    className={cn(
                      "tabular-nums",
                      skipped && "text-muted-foreground",
                      isSlow(job.durationMs, usualDurationMs(history, job.name)) && "text-warning",
                    )}
                  >
                    {skipped ? "skipped" : formatMs(job.durationMs)}
                  </span>
                );
              },
            },
            {
              header: "Usually",
              align: "end",
              cell: (job) => {
                const usual = usualDurationMs(history, job.name);
                return (
                  <span className="text-muted-foreground tabular-nums">{formatMs(usual)}</span>
                );
              },
            },
            {
              header: "Queued",
              align: "end",
              cell: (job) => {
                const skipped = job.conclusion === "skip";
                return (
                  <span
                    className={cn(
                      "tabular-nums",
                      !skipped && isLongQueue(job.queuedMs, usualQueuedMs(history, job.name))
                        ? "text-warning"
                        : "text-muted-foreground",
                    )}
                  >
                    {skipped ? "-" : formatMs(job.queuedMs)}
                  </span>
                );
              },
            },
            ...(showResources
              ? RESOURCES.map(({ key, label, short }) => ({
                  header: (
                    <span title={`Peak ${label.toLowerCase()} use, as a share of the runner`}>
                      {short}
                    </span>
                  ),
                  align: "end" as const,
                  cell: (job: Job) => (
                    <ResourceCell
                      value={peaks?.[job.jobId]?.[key]}
                      label={label}
                      flag={key !== "cpu"}
                    />
                  ),
                }))
              : []),
            {
              header: "Earlier runs",
              // As wide as the longest strip (20 bars) in every state, so the
              // columns don't move when the history lands.
              cell: (job) => (
                <div className="w-30">
                  {history === undefined ? (
                    <Skeleton className="h-3.5 w-full" />
                  ) : history && history.runs.length > 0 ? (
                    <HistoryStrip job={job} history={history} />
                  ) : (
                    <span className="text-muted-foreground text-xs">none</span>
                  )}
                </div>
              ),
            },
            {
              header: "",
              cell: (job) => (
                <Link
                  to="/cicd/workflows/$repo/$workflowName/jobs/$jobName"
                  params={{ repo: run.repo, workflowName: run.workflowName, jobName: job.name }}
                  className="text-muted-foreground hover:text-foreground relative z-10 block"
                  aria-label={`${job.name} over time`}
                  title={`${job.name} over time: failures, run time, queue`}
                >
                  <ChartColumn className="size-4" />
                </Link>
              ),
            },
          ]}
        />
      </div>
    </DetailSection>
  );
}

function TimelineSection({ run, jobs }: { run: Run; jobs: Job[] }) {
  return (
    <DetailSection title="Timeline">
      <div className="overflow-hidden rounded-md border">
        <JobTimeline
          startMs={run.startMs}
          durationMs={run.durationMs}
          jobs={jobs}
          renderName={(job, name) => (
            <Link
              to="/cicd/runs/$traceId/jobs/$jobId"
              params={{ traceId: run.traceId, jobId: job.jobId }}
              className="min-w-0 hover:underline"
            >
              {name}
            </Link>
          )}
        />
      </div>
    </DetailSection>
  );
}

/**
 * A run at a glance, laid out like an error's detail: where each job failed
 * and how that compares with the default branch, or how the run's time
 * compares; then every job against its recent runs, and the run's timeline.
 */
export function RunSummary({
  run,
  jobs,
  stepsByJobId,
  history,
  peaks,
}: {
  run: Run;
  jobs: Job[];
  peaks: Record<string, JobResourcePeak> | undefined;
  stepsByJobId: Record<string, Step[]>;
  /** Undefined while loading; null when the run has no history. */
  history: RunHistory | null | undefined;
}) {
  const failed = jobs.filter((job) => job.conclusion === "failure");
  return (
    <ScrollArea render={<main />} className="min-h-0 flex-1">
      <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 pt-5 pb-10">
        {failureSections(jobs, stepsByJobId).map(({ job, step }) => (
          <FailureSection key={job.jobId} run={run} job={job} step={step} history={history} />
        ))}
        {failed.length === 0 && <RunTimeSection run={run} jobs={jobs} history={history} />}
        <JobsSection run={run} jobs={jobs} history={history} peaks={peaks} />
        {run.conclusion !== "skip" && <TimelineSection run={run} jobs={jobs} />}
      </div>
    </ScrollArea>
  );
}
