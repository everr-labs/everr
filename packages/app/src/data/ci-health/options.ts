import { dataInfiniteQueryOptions, dataQueryOptions } from "@everr/ui/lib/query-options";
import { withViewerTimeRange } from "@everr/ui/lib/time-range";
import type { CiScope } from "../ci-scope";
import { CI_TABLE_PAGE, type CiStatKey } from "./schemas";
import { getCiOverview, getCiStats } from "./server";

export const ciOverviewOptions = (input: CiScope) =>
  dataQueryOptions({
    queryKey: ["ciHealth", "overview", input],
    queryFn: () => getCiOverview({ data: withViewerTimeRange(input) }),
  });

/**
 * The level under a scope (workflows, jobs or steps), ranked by `sort`, a page
 * at a time: each next page continues the ranking where the last one ended.
 */
export const ciStatsOptions = (scope: CiScope, sort: CiStatKey | undefined) =>
  dataInfiniteQueryOptions({
    queryKey: ["ciHealth", "stats", scope, sort],
    queryFn: ({ pageParam }: { pageParam: number }) =>
      getCiStats({
        data: withViewerTimeRange({ ...scope, sort, offset: pageParam, limit: CI_TABLE_PAGE }),
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) => {
      const shown = pages.reduce((sum, page) => sum + page.rows.length, 0);
      return shown < lastPage.total ? shown : undefined;
    },
  });
