import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import {
  readPersistentLocalCache,
  seedPersistentLocalCache,
} from "@everr/ui/testing/persistent-local-cache";
import { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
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
  afterEach(async () => {
    await clearPersistentLocalCache();
  });

  const withValues = (values: string[]) =>
    ({
      attributeValues: async () => values,
      attributeKeys: async () => [],
    }) as unknown as AttributeRepositoryLike;
  const neverAnswers = {
    attributeValues: () => new Promise(() => {}),
    attributeKeys: () => new Promise(() => {}),
  } as unknown as AttributeRepositoryLike;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("stores an unsearched values list", async () => {
    await seedPersistentLocalCache();
    const options = attributeValuesOptions(
      withValues(["/a", "/b"]),
      { timeRange, source: "span", key: "http.route" },
      { domain: "traces" },
    );

    await new QueryClient().fetchQuery(options);

    await waitFor(async () =>
      expect(await readPersistentLocalCache(options.queryKey)).toEqual(["/a", "/b"]),
    );
  });

  it("never stores a searched values list", async () => {
    await seedPersistentLocalCache();
    const options = attributeValuesOptions(
      withValues(["/a"]),
      { timeRange, source: "span", key: "http.route", search: "/a" },
      { domain: "traces" },
    );

    await new QueryClient().fetchQuery(options);
    await settle();

    expect(await readPersistentLocalCache(options.queryKey)).toBeUndefined();
  });

  it("opens with the stored keys before the request returns", async () => {
    const options = attributeKeysOptions(neverAnswers, { timeRange }, { domain: "traces" });
    await seedPersistentLocalCache([[options.queryKey, [{ source: "span", key: "http.route" }]]]);

    expect(await new QueryClient().ensureQueryData(options)).toEqual([
      { source: "span", key: "http.route" },
    ]);
  });
});
