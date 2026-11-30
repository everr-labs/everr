import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import {
  readPersistentLocalCache,
  seedPersistentLocalCache,
} from "@everr/ui/testing/persistent-local-cache";
import {
  QueryClient,
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { attributeKeysOptions, attributeValuesOptions } from "./options";
import type { AttributeRepositoryLike } from "./repository";

const repo = {} as AttributeRepositoryLike;
const timeRange = { from: "now-1h", to: "now" };

describe("attribute options", () => {
  it("namespaces the keys query by domain", () => {
    const opts = attributeKeysOptions(repo, { timeRange }, { domain: "traces" });
    expect(opts.queryKey).toEqual(["traces", "attributeKeys", timeRange]);
  });

  it("namespaces the values query by domain, source, key, and search", () => {
    const opts = attributeValuesOptions(
      repo,
      { timeRange, source: "span", key: "http.route" },
      { domain: "traces" },
    );
    expect(opts.queryKey).toEqual([
      "traces",
      "attributeValues",
      timeRange,
      "span",
      "http.route",
      "",
    ]);
  });

  it("includes the search term in the values query key", () => {
    const opts = attributeValuesOptions(
      repo,
      { timeRange, source: "span", key: "http.route", search: "/api" },
      { domain: "traces" },
    );
    expect(opts.queryKey).toEqual([
      "traces",
      "attributeValues",
      timeRange,
      "span",
      "http.route",
      "/api",
    ]);
  });
});

describe("attribute options last known list", () => {
  afterEach(() => {
    clearPersistentLocalCache();
  });

  const withValues = (values: string[]) =>
    ({
      attributeValues: async () => values,
      attributeKeys: async () => [],
    }) as unknown as AttributeRepositoryLike;
  const valuesKey = ["traces", "attributeValues", "span", "http.route"];
  /** What a dropdown shows when it opens, before any request. */
  function opensWith<TData, TQueryKey extends QueryKey>(
    options: QueryObserverOptions<TData, Error, TData, TData, TQueryKey>,
  ) {
    return new QueryObserver(new QueryClient(), options).getCurrentResult().data;
  }

  it("stores an unsearched values list without the time range", async () => {
    await seedPersistentLocalCache();

    await new QueryClient().fetchQuery(
      attributeValuesOptions(
        withValues(["/a", "/b"]),
        { timeRange, source: "span", key: "http.route" },
        { domain: "traces" },
      ),
    );

    expect(readPersistentLocalCache(valuesKey)).toEqual(["/a", "/b"]);
    expect(
      opensWith(
        attributeValuesOptions(
          repo,
          { timeRange: { from: "now-1d", to: "now" }, source: "span", key: "http.route" },
          { domain: "traces" },
        ),
      ),
    ).toEqual(["/a", "/b"]);
  });

  it("never stores or shows a searched values list", async () => {
    await seedPersistentLocalCache([[valuesKey, ["/a", "/b"]]]);
    const options = attributeValuesOptions(
      withValues(["/a"]),
      { timeRange, source: "span", key: "http.route", search: "/a" },
      { domain: "traces" },
    );

    expect(opensWith(options)).toBeUndefined();
    await new QueryClient().fetchQuery(options);
    expect(readPersistentLocalCache(valuesKey)).toEqual(["/a", "/b"]);
  });

  it("shows the last known keys until the first fetch returns", async () => {
    await seedPersistentLocalCache([
      [["traces", "attributeKeys"], [{ source: "span", key: "http.route" }]],
    ]);

    expect(opensWith(attributeKeysOptions(repo, { timeRange }, { domain: "traces" }))).toEqual([
      { source: "span", key: "http.route" },
    ]);
  });
});
