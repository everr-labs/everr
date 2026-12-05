import { appQueryOptions } from "@everr/ui/lib/query-options";
import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { type TimeRange, toClickHouseDateTime, inViewerTimeRange } from "@everr/ui/lib/time-range";
import { keepPreviousData } from "@tanstack/react-query";
import { z } from "zod";
import type { LogsRepositoryLike } from "../../logs/data/repository";
import type { MetricsRepositoryLike } from "../../metrics/data/repository";
import type { ProfilesRepositoryLike } from "../../profiles/data/repository";
import type { TracesRepositoryLike } from "../../traces/data/repository";
import { ENVIRONMENT_ATTRIBUTE } from "../ui/dedicated-attributes";

// The Explore Service/Environment filters are shared params that persist across
// the Logs/Errors/Traces/Metrics/Profiles views, so their option lists must be
// view-independent too: a service that only emits traces should still be
// selectable while you are on Logs. These builders union the values across the
// signals (logs + traces + metrics + profiles; errors are exception logs, a
// subset of logs) so the dropdowns are identical wherever you are. `selected`
// is folded in so a chosen value never disappears
// from the list just because it has aged out of the current time range.
export type ProfileFilterOptionsRepo = Pick<
  ProfilesRepositoryLike,
  "listServices" | "attributeValues"
>;

function mergeOptions(...lists: string[][]): string[] {
  return Array.from(new Set(lists.flat().filter((value) => value.length > 0))).sort((a, b) =>
    a.localeCompare(b),
  );
}

type MetricsFilterSource = Pick<MetricsRepositoryLike, "services" | "environments">;

// One shape for both lists, so the pair has one options type.
function unionOptions(
  list: "union-service-options" | "union-environment-options",
  input: { timeRange: TimeRange; selected: string[] },
  load: (timeRange: TimeRange) => Promise<string[]>,
) {
  // oxlint-disable-next-line query/exhaustive-deps -- `load` reads the injected repositories; the list name and the range are the key
  return appQueryOptions({
    queryKey: ["explore", list, input.timeRange] as const,
    queryFn: () => inViewerTimeRange(input.timeRange, [], load),
    // Fold selected values in here (not in queryFn) so a chosen-but-aged-out
    // value stays listed without forcing a refetch when the selection changes.
    select: (data: string[]) => mergeOptions(data, input.selected),
    // A time range change shows the previous range's list until its own arrives.
    placeholderData: keepPreviousData,
    persister: localCache.persister(z.array(z.string())),
  });
}

export function unionServiceOptions(
  logsRepo: LogsRepositoryLike,
  tracesRepo: TracesRepositoryLike,
  input: { timeRange: TimeRange; selected: string[] },
  metricsRepo: MetricsFilterSource,
  profilesRepo: ProfileFilterOptionsRepo,
) {
  return unionOptions("union-service-options", input, async (timeRange) => {
    const [logOptions, traceIdentities, metricServices, profileServices] = await Promise.all([
      logsRepo.filterOptions({ timeRange }),
      tracesRepo.listServiceIdentities({
        fromTs: toClickHouseDateTime(new Date(timeRange.from)),
        toTs: toClickHouseDateTime(new Date(timeRange.to)),
      }),
      metricsRepo.services({ timeRange }),
      profilesRepo.listServices({ timeRange }),
    ]);
    return mergeOptions(
      logOptions.services,
      traceIdentities.map((identity) => identity.serviceName),
      metricServices,
      profileServices,
    );
  });
}

export function unionEnvironmentOptions(
  logsRepo: LogsRepositoryLike,
  tracesRepo: TracesRepositoryLike,
  input: { timeRange: TimeRange; selected: string[] },
  metricsRepo: MetricsFilterSource,
  profilesRepo: ProfileFilterOptionsRepo,
) {
  return unionOptions("union-environment-options", input, async (timeRange) => {
    const attributeInput = {
      timeRange,
      source: ENVIRONMENT_ATTRIBUTE.source,
      key: ENVIRONMENT_ATTRIBUTE.key,
    };
    const [logEnvironments, traceEnvironments, metricEnvironments, profileEnvironments] =
      await Promise.all([
        logsRepo.attributeValues(attributeInput),
        tracesRepo.attributeValues(attributeInput),
        metricsRepo.environments({ timeRange }),
        profilesRepo.attributeValues(attributeInput),
      ]);
    return mergeOptions(
      logEnvironments,
      traceEnvironments,
      metricEnvironments,
      profileEnvironments,
    );
  });
}
