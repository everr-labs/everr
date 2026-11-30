import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import type { TimeRange } from "@everr/ui/lib/time-range";
import {
  readPersistentLocalCache,
  seedPersistentLocalCache,
} from "@everr/ui/testing/persistent-local-cache";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { LogsRepositoryLike } from "../../logs/data/repository";
import type { TracesRepositoryLike } from "../../traces/data/repository";
import { unionEnvironmentOptions, unionServiceOptions } from "./explore-filter-options";

const timeRange: TimeRange = { from: "now-1h", to: "now" };

function logsRepo(services: string[], environments: string[]) {
  return {
    filterOptions: async () => ({ services }),
    attributeValues: async () => environments,
  } as unknown as LogsRepositoryLike;
}

function tracesRepo(serviceNames: string[], environments: string[]) {
  return {
    listServiceIdentities: async () =>
      serviceNames.map((serviceName) => ({
        serviceName,
        serviceNamespace: "",
      })),
    attributeValues: async () => environments,
  } as unknown as TracesRepositoryLike;
}

const noMetrics = { services: async () => [], environments: async () => [] };
const noProfiles = { listServices: async () => [], attributeValues: async () => [] };

/** The list a dropdown shows once its request returns. */
async function listed(options: ReturnType<typeof unionServiceOptions>) {
  const fetched = await new QueryClient().fetchQuery(options);
  return options.select?.(fetched);
}

describe("unionServiceOptions", () => {
  it("unions logs + traces services, deduped and sorted", async () => {
    const options = unionServiceOptions(
      logsRepo(["web", "api"], []),
      tracesRepo(["api", "worker"], []),
      { timeRange, selected: [] },
      noMetrics,
      noProfiles,
    );
    expect(await listed(options)).toEqual(["api", "web", "worker"]);
  });

  it("drops empty service names from either source", async () => {
    const options = unionServiceOptions(
      logsRepo(["web", ""], []),
      tracesRepo(["", "api"], []),
      {
        timeRange,
        selected: [],
      },
      noMetrics,
      noProfiles,
    );
    expect(await listed(options)).toEqual(["api", "web"]);
  });

  it("keeps a selected-but-unlisted service visible", async () => {
    const options = unionServiceOptions(
      logsRepo(["web"], []),
      tracesRepo(["api"], []),
      {
        timeRange,
        selected: ["aged-out"],
      },
      noMetrics,
      noProfiles,
    );
    expect(await listed(options)).toEqual(["aged-out", "api", "web"]);
  });
});

describe("with metrics", () => {
  const metricsRepo = {
    services: async () => ["collector", "api"],
    environments: async () => ["production", "canary"],
  };

  it("adds services that send only metrics", async () => {
    const options = unionServiceOptions(
      logsRepo(["web"], []),
      tracesRepo(["api"], []),
      { timeRange, selected: [] },
      metricsRepo,
      noProfiles,
    );
    expect(await listed(options)).toEqual(["api", "collector", "web"]);
  });

  it("adds environments that only metrics report", async () => {
    const options = unionEnvironmentOptions(
      logsRepo([], ["production"]),
      tracesRepo([], ["staging"]),
      { timeRange, selected: [] },
      metricsRepo,
      noProfiles,
    );
    expect(await listed(options)).toEqual(["canary", "production", "staging"]);
  });
});

describe("unionEnvironmentOptions", () => {
  it("unions logs + traces environments, deduped and sorted", async () => {
    const options = unionEnvironmentOptions(
      logsRepo([], ["production", "staging"]),
      tracesRepo([], ["staging", "dev"]),
      { timeRange, selected: [] },
      noMetrics,
      noProfiles,
    );
    expect(await listed(options)).toEqual(["dev", "production", "staging"]);
  });
});

describe("profiles in the shared options", () => {
  const profilesRepo = {
    listServices: async () => ["profiler-only"],
    attributeValues: async () => ["perf"],
  };

  it("lists a service that only sends profiles", async () => {
    const options = unionServiceOptions(
      logsRepo(["web"], []),
      tracesRepo(["api"], []),
      { timeRange, selected: [] },
      noMetrics,
      profilesRepo,
    );
    expect(await listed(options)).toEqual(["api", "profiler-only", "web"]);
  });

  it("lists an environment that only profiles carry", async () => {
    const options = unionEnvironmentOptions(
      logsRepo([], ["prod"]),
      tracesRepo([], []),
      { timeRange, selected: [] },
      noMetrics,
      profilesRepo,
    );
    expect(await listed(options)).toEqual(["perf", "prod"]);
  });
});

describe("last known options", () => {
  afterEach(() => {
    clearPersistentLocalCache();
  });

  const key = ["explore", "union-service-options"];
  const sources = [logsRepo(["web"], []), tracesRepo([], [])] as const;

  it("stores a fetched list under a key without the time range", async () => {
    await seedPersistentLocalCache();
    const options = unionServiceOptions(
      ...sources,
      { timeRange, selected: [] },
      noMetrics,
      noProfiles,
    );

    await listed(options);

    expect(readPersistentLocalCache(key)).toEqual(["web"]);
  });

  it("does not replace the last known list with an empty one", async () => {
    await seedPersistentLocalCache([[key, ["api"]]]);
    const options = unionServiceOptions(
      logsRepo([], []),
      tracesRepo([], []),
      { timeRange, selected: [] },
      noMetrics,
      noProfiles,
    );

    await listed(options);

    expect(readPersistentLocalCache(key)).toEqual(["api"]);
  });

  it("stores environments apart from services", async () => {
    await seedPersistentLocalCache();
    const options = unionEnvironmentOptions(
      logsRepo([], ["production"]),
      tracesRepo([], []),
      { timeRange, selected: [] },
      noMetrics,
      noProfiles,
    );

    await listed(options);

    expect(readPersistentLocalCache(["explore", "union-environment-options"])).toEqual([
      "production",
    ]);
    expect(readPersistentLocalCache(key)).toBeUndefined();
  });
});
