import { RunsHistogram } from "@everr/telemetry-explorer/runs";
import { ScrollArea } from "@everr/ui/components/scroll-area";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import { z } from "zod";
import { CI_STAT_KEYS, type CiStatKey } from "#app/data/ci-health/schemas.ts";
import type { CiScope } from "#app/data/ci-scope.ts";
import { periodLabel } from "#app/lib/period-label.ts";
import { TimeRangeSearchSchema } from "#app/lib/time-range.ts";
import { CI_LEVEL, CI_TABLE_PANEL } from "./ci-layout";
import { CiSummary } from "./ci-summary";
import { CiTabs } from "./ci-tabs";

/** What every CI level keeps in its URL: the range and the number its table is ranked by. */
export const CiLevelSearchSchema = TimeRangeSearchSchema.extend({
  /** The number the table is ranked by, worst first. */
  sort: z.enum(CI_STAT_KEYS).optional().catch(undefined),
});

/** For a level with a Runs tab: whether its runs chart shows. */
export const showVolumeSearch = z.boolean().default(true).catch(true);

/** Ranks the table by `stat`, or stops ranking when it already is. */
export function useToggleSort(sort: CiStatKey | undefined) {
  const navigate = useNavigate();
  return (stat: CiStatKey) =>
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, sort: stat === sort ? undefined : stat }),
      replace: true,
    });
}

/**
 * A CI level, from all of CI to a job: its header, its numbers with what
 * needs attention, then its tabs over the level below and its runs. The tab
 * shown first has no `tab` in the URL.
 */
export function CiLevel<Tab extends string>({
  header,
  scope,
  tabs,
  tab,
  children,
}: {
  header: ReactNode;
  scope: CiScope;
  /** The tabs in order, the first shown by default; each is labelled by its key. */
  tabs: readonly Tab[];
  tab: Tab;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {header}
      <ScrollArea render={<main />} className="min-h-0 flex-1" viewportClassName="flex flex-col">
        <div className={CI_LEVEL}>
          <CiSummary scope={scope} period={periodLabel(scope.timeRange)} />
          <div className={CI_TABLE_PANEL}>
            <CiTabs
              tabs={tabs.map((key) => ({
                key,
                active: key === tab,
                render: (className) => (
                  <Link
                    to="."
                    search={(prev) => ({ ...prev, tab: key === tabs[0] ? undefined : key })}
                    replace
                    className={className}
                  >
                    {key.charAt(0).toUpperCase() + key.slice(1)}
                  </Link>
                ),
              }))}
            />
            <ScrollArea className="min-h-0 flex-1" orientation="both">
              {children}
            </ScrollArea>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}

/** A level's runs over time; dragging across it narrows the range. */
export function CiRunsHistogram(
  props: Omit<ComponentProps<typeof RunsHistogram>, "onShowVolumeChange" | "onRangeSelect">,
) {
  const navigate = useNavigate();
  return (
    <RunsHistogram
      {...props}
      onShowVolumeChange={(show) =>
        void navigate({ to: ".", search: (prev) => ({ ...prev, showVolume: show }), replace: true })
      }
      onRangeSelect={(from, to) =>
        void navigate({
          to: ".",
          search: (prev) => ({ ...prev, from: from.toISOString(), to: to.toISOString() }),
        })
      }
    />
  );
}
