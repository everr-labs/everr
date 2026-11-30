import { appQueryOptions } from "@everr/ui/lib/query-options";
import { inViewerTimeRange, type TimeRange } from "@everr/ui/lib/time-range";
import type { AttributeRepositoryLike } from "./repository";
import type { AttributeSource } from "./schemas";

// The lists below keep their last result in the browser under a key without
// the time range: the last known list is the best guess for any range, so a
// dropdown opens with it after a reload or a time range change.

export function attributeKeysOptions(
  repo: AttributeRepositoryLike,
  input: { timeRange: TimeRange },
  opts: { domain: string },
) {
  // oxlint-disable-next-line query/exhaustive-deps -- DI repo / input already in key; not a real missing dep
  return appQueryOptions({
    queryKey: [opts.domain, "attributeKeys", input.timeRange] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, [], (timeRange) =>
        repo.attributeKeys({ ...input, timeRange }),
      ),
    persist: { shared: [opts.domain, "attributeKeys"] },
  });
}

export function attributeValuesOptions(
  repo: AttributeRepositoryLike,
  input: {
    timeRange: TimeRange;
    source: AttributeSource;
    key: string;
    search?: string;
  },
  opts: { domain: string },
) {
  // oxlint-disable-next-line query/exhaustive-deps -- DI repo / input already in key; not a real missing dep
  return appQueryOptions({
    queryKey: [
      opts.domain,
      "attributeValues",
      input.timeRange,
      input.source,
      input.key,
      input.search ?? "",
    ] as const,
    queryFn: () =>
      inViewerTimeRange(input.timeRange, [], (timeRange) =>
        repo.attributeValues({ ...input, timeRange }),
      ),
    // Keeps the last results while typing, so the list does not collapse and
    // regrow on every keystroke. Only for the same attribute, and only results
    // a request returned: a stored list never stands in for a search.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === input.source &&
      previousQuery.queryKey[4] === input.key &&
      previousQuery.state.dataUpdateCount > 0
        ? previous
        : undefined,
    // A searched list is a slice of the full one, so it is never stored.
    persist: input.search
      ? undefined
      : { shared: [opts.domain, "attributeValues", input.source, input.key] },
  });
}
