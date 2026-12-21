import { ConclusionIcon } from "@everr/telemetry-explorer/runs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@everr/ui/components/select";
import { ToggleGroup, ToggleGroupItem } from "@everr/ui/components/toggle-group";
import { formatDuration } from "@everr/ui/lib/formatting";
import { formatRelativeTime } from "@everr/ui/lib/timestamp";
import { cn } from "@everr/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import type { WorkflowRunItem, WorkflowRunsInput } from "#app/data/workflows/schemas.ts";
import { CiTable, ROW_LINK } from "./ci-table";
import { FailedAtLink } from "./failed-at-link";

type Conclusion = NonNullable<WorkflowRunsInput["conclusion"]>;

const RESULTS: { value: Conclusion | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "failure", label: "Failed" },
  { value: "success", label: "Passed" },
  { value: "cancellation", label: "Cancelled" },
];
const ALL_BRANCHES = "__all__";

/** The filters over a workflow's Runs tab: one result, one branch. */
export function WorkflowRunsFilters({
  branches,
  branch,
  conclusion,
  onChange,
}: {
  branches: string[];
  branch?: string;
  conclusion?: Conclusion;
  onChange: (patch: { branch?: string; conclusion?: Conclusion }) => void;
}) {
  return (
    <div className="bg-muted/20 flex flex-wrap items-center gap-3 border-b px-4 py-1.5">
      <ToggleGroup
        value={[conclusion ?? "all"]}
        onValueChange={(next: string[]) => {
          const result = RESULTS.find((r) => r.value === next[0]);
          if (!result) return;
          onChange({ branch, conclusion: result.value === "all" ? undefined : result.value });
        }}
        variant="outline"
        size="sm"
      >
        {RESULTS.map((result) => (
          <ToggleGroupItem key={result.value} value={result.value} className="text-xs">
            {result.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Select
        value={branch ?? ALL_BRANCHES}
        onValueChange={(value) =>
          onChange({
            conclusion,
            branch: value === ALL_BRANCHES || !value ? undefined : String(value),
          })
        }
      >
        <SelectTrigger size="sm" className="w-56 text-xs" aria-label="Branch">
          <SelectValue>{branch ?? "All branches"}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_BRANCHES}>All branches</SelectItem>
          {branches.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** A workflow's latest runs, newest first, with where the failed ones failed. */
export function WorkflowRunsList({ runs }: { runs: WorkflowRunItem[] }) {
  return (
    <CiTable
      rows={runs}
      rowKey={(run) => run.traceId}
      empty="No runs match in this range."
      columns={[
        {
          header: "Run",
          cell: (run) => (
            <Link
              to="/cicd/runs/$traceId"
              params={{ traceId: run.traceId }}
              className={cn("flex items-center gap-2 font-mono text-xs", ROW_LINK)}
            >
              <ConclusionIcon conclusion={run.conclusion} className="size-3.5 shrink-0" />
              {run.runId}
              {run.runAttempt > 1 && (
                <span className="text-muted-foreground">#{run.runAttempt}</span>
              )}
            </Link>
          ),
        },
        {
          header: "Commit",
          grow: true,
          cell: (run) => (
            <span className="block truncate" title={run.title}>
              {run.title}
            </span>
          ),
        },
        {
          header: "Branch",
          cell: (run) => (
            <span
              className="text-muted-foreground block max-w-48 truncate text-xs"
              title={run.branch}
            >
              {run.branch}
            </span>
          ),
        },
        {
          header: "Failed at",
          cell: (run) => (
            <span className="block max-w-56 truncate text-xs">
              {run.failedAt && <FailedAtLink traceId={run.traceId} failedAt={run.failedAt} />}
            </span>
          ),
        },
        {
          header: "Duration",
          align: "end",
          cell: (run) => (
            <span className="tabular-nums">
              {run.conclusion === "skip" ? (
                <span className="text-muted-foreground">skipped</span>
              ) : (
                formatDuration(run.durationMs, "ms")
              )}
            </span>
          ),
        },
        {
          header: "Started",
          align: "end",
          cell: (run) => (
            <span className="text-muted-foreground text-xs tabular-nums">
              {formatRelativeTime(run.startMs)}
            </span>
          ),
        },
      ]}
    />
  );
}
