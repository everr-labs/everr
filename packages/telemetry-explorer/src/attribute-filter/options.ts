import { appQueryOptions } from "@everr/ui/lib/query-options";
import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { inViewerTimeRange, type TimeRange } from "@everr/ui/lib/time-range";
import { keepPreviousData } from "@tanstack/react-query";
import type { AttributeRepositoryLike } from "./repository";
import { z } from "zod";
import { AttributeSourceSchema, type AttributeSource } from "./schemas";

const AttributeKeysSchema = z.array(z.object({ source: AttributeSourceSchema, key: z.string() }));
const AttributeValuesSchema = z.array(z.string());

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
    // A time range change shows the previous range's keys until its own arrive.
    placeholderData: keepPreviousData,
    persister: localCache.persister(AttributeKeysSchema),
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
    // A searched list is a slice of the full one, so it is not kept.
    persister: input.search ? undefined : localCache.persister(AttributeValuesSchema),
  });
}
