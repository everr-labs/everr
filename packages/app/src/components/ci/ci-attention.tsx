import { ConclusionIcon } from "@everr/telemetry-explorer/runs";
import { formatRelativeTime } from "@everr/ui/lib/timestamp";
import { cn } from "@everr/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { Repeat, TrendingUp } from "lucide-react";
import { Skeleton } from "@everr/ui/components/skeleton";
import { type ReactNode, useState } from "react";
import type {
  AttentionItem,
  CiAttention,
  AttentionSubject,
  ChangeItem,
  ChangeMetric,
  FailingItem,
  FlakyItem,
} from "#app/data/ci-attention/schemas.ts";
import type { CiScope } from "#app/data/ci-scope.ts";
import { formatMs } from "#app/lib/formatting.ts";
import { CI_PANEL } from "./ci-layout";
import { rate } from "./ci-stats";
import { NESTED_LINK, ROW_LINK } from "./ci-table";
import { FailedAtLink } from "./failed-at-link";

/** A scope, as the attention list reads it. */
type AttentionScope = CiScope & {
  /** Whether names start with their repository: only when there is more than one. */
  showRepo: boolean;
};

/** Whether a subject is the scope itself, so naming it would only repeat the page's title. */
const isSelf = (scope: CiScope, subject: AttentionSubject) =>
  scope.jobName
    ? subject.jobName === scope.jobName
    : Boolean(scope.workflowName) &&
      !subject.jobName &&
      subject.workflowName === scope.workflowName;

/** Where a workflow or job is, leaving out what the scope already says. */
function Where({ scope, subject }: { scope: AttentionScope; subject: AttentionSubject }) {
  const parents = [
    ...(scope.showRepo && !scope.workflowName ? [subject.repo] : []),
    ...(scope.workflowName || !subject.jobName ? [] : [subject.workflowName]),
  ];
  return (
    <span className="min-w-0 truncate">
      {parents.length > 0 && (
        <span className="text-muted-foreground">{parents.join(" / ")} / </span>
      )}
      {subject.jobName ?? subject.workflowName}
    </span>
  );
}

/** A row's link to the job's page, or the workflow's when it is about the whole workflow. */
function SubjectLink({ subject, children }: { subject: AttentionSubject; children: ReactNode }) {
  const className = cn("flex min-w-0", ROW_LINK);
  return subject.jobName ? (
    <Link
      to="/cicd/workflows/$repo/$workflowName/jobs/$jobName"
      params={{ repo: subject.repo, workflowName: subject.workflowName, jobName: subject.jobName }}
      search={true}
      className={className}
    >
      {children}
    </Link>
  ) : (
    <Link
      to="/cicd/workflows/$repo/$workflowName"
      params={{ repo: subject.repo, workflowName: subject.workflowName }}
      search={true}
      className={className}
    >
      {children}
    </Link>
  );
}

/** The subject, linked, or nothing when it is the page's own. */
const subjectOf = (scope: AttentionScope, subject: AttentionSubject) =>
  isSelf(scope, subject) ? undefined : (
    <SubjectLink subject={subject}>
      <Where scope={scope} subject={subject} />
    </SubjectLink>
  );

const CHANGE_LABEL: Record<ChangeMetric, { label: string; format: (value: number) => string }> = {
  failureRate: { label: "Failure rate", format: rate },
  duration: { label: "Median duration", format: formatMs },
  queue: { label: "Median queue", format: formatMs },
  runnerMinutes: { label: "Runner minutes", format: (v) => v.toLocaleString() },
};

/**
 * One thing to look at, as a sentence: the workflow or job it is about, then
 * what happened. The name is left out when it is the page's own.
 */
function AttentionRow({
  icon,
  subject,
  detail,
  aside,
}: {
  icon: ReactNode;
  subject?: ReactNode;
  detail: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="hover:bg-muted/50 relative flex h-10 items-center gap-3 border-b px-4 text-sm leading-tight last:border-b-0">
      <span className="flex w-4 shrink-0 justify-center">{icon}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {subject && <span className="flex max-w-[50%] min-w-0 shrink-0">{subject}</span>}
        <span className="text-muted-foreground flex min-w-0 items-center gap-1 truncate">
          {detail}
        </span>
      </span>
      <span className="text-muted-foreground w-20 shrink-0 text-right text-xs">{aside}</span>
    </div>
  );
}

function FailingRow({ scope, item }: { scope: AttentionScope; item: FailingItem }) {
  return (
    <AttentionRow
      icon={<ConclusionIcon conclusion="failure" className="size-3.5" />}
      subject={subjectOf(scope, item.subject)}
      detail={
        <>
          <span className="shrink-0">Failing on {item.branch} since</span>
          <Link
            to="/cicd/runs/$traceId"
            params={{ traceId: item.since.traceId }}
            className={cn(NESTED_LINK, "text-foreground shrink-0 font-mono")}
          >
            #{item.since.runId}
          </Link>
          {item.job && (
            <>
              <span className="shrink-0">at</span>
              <span className="flex min-w-0">
                <FailedAtLink
                  className="text-foreground"
                  traceId={item.latest.traceId}
                  failedAt={item.job}
                />
              </span>
            </>
          )}
        </>
      }
      aside={formatRelativeTime(item.latest.startMs)}
    />
  );
}

function ChangeRow({ scope, item }: { scope: AttentionScope; item: ChangeItem }) {
  const { label, format } = CHANGE_LABEL[item.metric];
  return (
    <AttentionRow
      icon={<TrendingUp className="text-destructive size-3.5" />}
      subject={subjectOf(scope, item.subject)}
      detail={
        <span className="truncate tabular-nums">
          {label} {format(item.before)} →{" "}
          <span className="text-destructive">{format(item.after)}</span>
        </span>
      }
    />
  );
}

function FlakyRow({ scope, item }: { scope: AttentionScope; item: FlakyItem }) {
  const latest = (children: ReactNode, className: string) => (
    <Link
      to="/cicd/runs/$traceId/jobs/$jobId"
      params={{ traceId: item.latestFailure.traceId, jobId: item.latestFailure.jobId }}
      className={className}
    >
      {children}
    </Link>
  );
  const text = `Flaky on ${item.commits} ${item.commits === 1 ? "commit" : "commits"}`;
  const self = isSelf(scope, item.subject);
  return (
    <AttentionRow
      icon={<Repeat className="text-warning size-3.5" />}
      subject={
        self
          ? undefined
          : latest(<Where scope={scope} subject={item.subject} />, cn("flex min-w-0", ROW_LINK))
      }
      detail={
        <span className="truncate" title="Failed and passed on the same commit">
          {self ? latest(text, cn(ROW_LINK, "hover:text-foreground")) : text}
        </span>
      }
      aside={formatRelativeTime(item.lastSeenMs)}
    />
  );
}

/** One item, as its kind reads. A new kind fails to compile here until it has a row. */
function AttentionItemRow({ scope, item }: { scope: AttentionScope; item: AttentionItem }) {
  switch (item.kind) {
    case "failing":
      return <FailingRow scope={scope} item={item} />;
    case "change":
      return <ChangeRow scope={scope} item={item} />;
    case "flaky":
      return <FlakyRow scope={scope} item={item} />;
  }
}

const itemKey = (item: AttentionItem) =>
  [
    item.kind,
    item.subject.repo,
    item.subject.workflowName,
    item.subject.jobName ?? "",
    item.kind === "change" ? item.metric : "",
  ].join("/");

/** How many items show before "Show more"; the panel is this many rows tall in every state. */
const VISIBLE_ROWS = 3;
/** Three `h-10` rows and the panel's border, so loading, empty and full panels are the same height. */
const PANEL_HEIGHT = "h-[122px]";

/**
 * What to look at in a scope, most urgent first, as the server ranked it. It
 * keeps one height while loading, when empty and with up to three items, so
 * the page under it never moves; more items wait behind "Show more".
 */
export function AttentionSection({
  scope,
  attention,
}: {
  scope: CiScope;
  /** Undefined while loading. */
  attention: CiAttention | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const items = attention?.items ?? [];
  const hidden = items.length - VISIBLE_ROWS;
  const attentionScope = { ...scope, showRepo: (attention?.repos ?? 0) > 1 };
  return (
    <section className="flex flex-col gap-2">
      <div className="flex h-5 items-center justify-between">
        <h2 className="text-sm font-medium">Needs attention</h2>
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="text-muted-foreground hover:text-foreground text-xs"
          >
            {expanded ? "Show fewer" : `Show ${hidden} more`}
          </button>
        )}
      </div>
      {!attention ? (
        <div className={cn(CI_PANEL, PANEL_HEIGHT)} aria-busy>
          {Array.from({ length: VISIBLE_ROWS }, (_, i) => (
            <div key={i} className="flex h-10 items-center gap-3 border-b px-4 last:border-b-0">
              <Skeleton className="size-3.5 rounded-full" />
              <Skeleton className="h-3.5 w-80 max-w-[60%]" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div
          className={cn(
            CI_PANEL,
            PANEL_HEIGHT,
            "text-muted-foreground flex items-center justify-center text-sm",
          )}
        >
          Nothing needs attention.
        </div>
      ) : (
        <div className={cn(CI_PANEL, !expanded && PANEL_HEIGHT)}>
          {(expanded ? items : items.slice(0, VISIBLE_ROWS)).map((item) => (
            <AttentionItemRow key={itemKey(item)} scope={attentionScope} item={item} />
          ))}
        </div>
      )}
    </section>
  );
}
