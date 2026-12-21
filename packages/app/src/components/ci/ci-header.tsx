import { Button } from "@everr/ui/components/button";
import { Skeleton } from "@everr/ui/components/skeleton";
import { ArrowLeft } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

/**
 * The top of a CI page, the same strip as an error's: back, title, a line
 * under it, then small facts. Actions sit on the right.
 */
export function CiHeader({
  back,
  icon,
  title,
  description,
  meta,
  actions,
}: {
  /** Where the back arrow goes: a link with an `aria-label`, and no children. */
  back?: ReactElement;
  icon?: ReactNode;
  title: ReactNode;
  /** One line under the title, such as where the run failed. */
  description?: ReactNode;
  /** Small facts in a row: counts, branch, time. */
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 items-start gap-3 border-b px-4 py-3">
      {back && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          nativeButton={false}
          render={back}
        >
          <ArrowLeft />
        </Button>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="flex items-center gap-2 text-base leading-6 font-semibold break-words">
          {icon}
          {title}
        </h1>
        {description ? (
          <div className="text-muted-foreground mt-0.5 line-clamp-2 text-sm break-words">
            {description}
          </div>
        ) : null}
        {meta ? (
          <div className="text-muted-foreground mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
            {meta}
          </div>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/** How many runs a level had, for a header's facts; a placeholder of the same height while loading. */
export function RunsStat({ runs }: { runs: number | undefined }) {
  if (runs === undefined) return <Skeleton className="inline-block h-4 w-14 align-middle" />;
  return <Stat value={runs.toLocaleString()} label={runs === 1 ? "run" : "runs"} />;
}

/** A number and what it counts, for a header's facts. */
function Stat({ value, label, title }: { value: ReactNode; label: string; title?: string }) {
  return (
    <span title={title}>
      <span className="text-foreground font-medium tabular-nums">{value}</span> {label}
    </span>
  );
}
