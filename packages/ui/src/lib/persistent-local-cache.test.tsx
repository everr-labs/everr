import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  type UseQueryOptions,
  useQuery,
} from "@tanstack/react-query";
import { openHarnessDb } from "@opfs-lsm/kv/testing";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { appQueryOptions } from "./query-options";
import { resetPersistentLocalCacheToMemory } from "../testing/persistent-local-cache";
import {
  clearPersistentLocalCache,
  fetchCurrentQuery,
  persistentLocalCacheForTests,
  persistLocally,
  persistLocallyAs,
  scopePersistentLocalCache,
  sweepPersistentLocalCache,
} from "./persistent-local-cache";

const page = { build: "build-1", userId: "user-1", organizationId: "org-a" };
const listKey = ["dashboards", "list"];
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await clearPersistentLocalCache();
  resetPersistentLocalCacheToMemory();
});

function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: settle };
}

/** What a query of the current scope with this key would start with. */
function stored(queryKey: QueryKey = listKey) {
  return persistentLocalCacheForTests.read(queryKey);
}

const afterTheStoredRead = <T,>(answer: () => T) =>
  new Promise<T>((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(answer());
      } catch (error) {
        reject(error);
      }
    }, 50);
  });

/** Lets a scheduled write land, for checks that nothing was stored. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** One visit: a page that fetches the list, which stores it. */
async function visit(list: string[], queryKey: QueryKey = listKey) {
  await new QueryClient().fetchQuery(
    // oxlint-disable-next-line query/exhaustive-deps -- `list` stands for what the server returns, not an input of the query
    appQueryOptions({ queryKey, queryFn: () => list, persister: persistLocally }),
  );
  await waitFor(async () => expect(await stored(queryKey)).toEqual(list));
}

type ListOptions = UseQueryOptions<string[], Error, string[], string[]>;

function List({ options }: { options: ListOptions }) {
  const { data } = useQuery(options);
  return <p>{data ? data.join(", ") : "loading"}</p>;
}

function renderList(queryClient: QueryClient, options: ListOptions) {
  return render(
    <QueryClientProvider client={queryClient}>
      <List options={options} />
    </QueryClientProvider>,
  );
}

describe("a persisted query on a page with a user and organization", () => {
  it("shows the stored result while it fetches the current one, then the fetched one", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout", "web"]);
    const fresh = deferred<string[]>();

    renderList(new QueryClient(), {
      queryKey: listKey,
      queryFn: () => fresh.promise,
      persister: persistLocally,
    });

    expect(await screen.findByText("checkout, web")).toBeTruthy();
    fresh.resolve(["api", "web"]);
    expect(await screen.findByText("api, web")).toBeTruthy();
    await waitFor(async () => expect(await stored()).toEqual(["api", "web"]));
  });

  it("fetches the current result once, even when the stored one is within staleTime", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryFn = vi.fn(async () => ["api"]);

    renderList(new QueryClient(), {
      queryKey: listKey,
      queryFn,
      staleTime: 60_000,
      persister: persistLocally,
    });

    expect(await screen.findByText("api")).toBeTruthy();
    await settle();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("gives a loader the stored result, then fetches the current one", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryClient = new QueryClient();
    const queryFn = vi.fn(() => afterTheStoredRead(() => ["api"]));

    const list = await queryClient.ensureQueryData({
      queryKey: listKey,
      queryFn,
      persister: persistLocally,
    });

    expect(list).toEqual(["checkout"]);
    await waitFor(() => expect(queryClient.getQueryData(listKey)).toEqual(["api"]));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("shows the current result when it answers before the stored one is read", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryFn = vi.fn(async () => ["api"]);

    const list = await new QueryClient().fetchQuery(
      appQueryOptions({ queryKey: listKey, queryFn, persister: persistLocally }),
    );

    expect(list).toEqual(["api"]);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("shows the stored result when the request fails before it is read", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const list = await queryClient.ensureQueryData({
      queryKey: listKey,
      queryFn: async (): Promise<string[]> => {
        throw new Error("offline");
      },
      persister: persistLocally,
    });

    expect(list).toEqual(["checkout"]);
    await waitFor(() =>
      expect(queryClient.getQueryState(listKey)?.error).toEqual(new Error("offline")),
    );
  });

  it("keeps a failed refresh of a stored result on the query, not as an unhandled rejection", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    try {
      await queryClient.ensureQueryData({
        queryKey: listKey,
        queryFn: () =>
          afterTheStoredRead((): string[] => {
            throw new Error("offline");
          }),
        persister: persistLocally,
      });
      await waitFor(() =>
        expect(queryClient.getQueryState(listKey)?.error).toEqual(new Error("offline")),
      );
      await settle();
    } finally {
      process.off("unhandledRejection", unhandled);
    }

    expect(queryClient.getQueryData(listKey)).toEqual(["checkout"]);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("does not show a stored result again once its refresh failed", async () => {
    scopePersistentLocalCache(page);
    await visit(["deleted-dashboard"]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await queryClient.ensureQueryData({
      queryKey: listKey,
      queryFn: () =>
        afterTheStoredRead((): string[] => {
          throw new Error("not found");
        }),
      persister: persistLocally,
    });
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.status).toBe("error"));

    await waitFor(async () => expect(await stored()).toBeUndefined());
  });

  it("keeps a stored result when the page cancels its refresh", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryClient = new QueryClient();
    const queryFn = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<string[]>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );

    await queryClient.ensureQueryData({ queryKey: listKey, queryFn, persister: persistLocally });
    await waitFor(() => expect(queryFn).toHaveBeenCalled());
    await queryClient.cancelQueries({ queryKey: listKey });
    await settle();

    expect(await stored()).toEqual(["checkout"]);
  });

  it("gives fetchCurrentQuery the fetched result, never the stored one, and stores it", async () => {
    scopePersistentLocalCache(page);
    await visit(["deleted-dashboard"]);
    const queryFn = vi.fn(async () => ["checkout"]);

    const list = await fetchCurrentQuery(new QueryClient(), {
      queryKey: listKey,
      queryFn,
      persister: persistLocally,
    });

    expect(list).toEqual(["checkout"]);
    expect(queryFn).toHaveBeenCalledTimes(1);
    await waitFor(async () => expect(await stored()).toEqual(["checkout"]));
  });

  it("starts a query whose key changed since the last visit from the result stored under its persist key", async () => {
    scopePersistentLocalCache(page);
    const persistKey = ["panel", "now-1h", "now"];
    await new QueryClient().fetchQuery(
      appQueryOptions({
        queryKey: ["panel", "2026-12-01T10:00:00Z"],
        queryFn: async () => ["at-ten"],
        persister: persistLocallyAs(persistKey),
      }),
    );
    await waitFor(async () => expect(await stored(persistKey)).toEqual(["at-ten"]));
    const fresh = deferred<string[]>();

    renderList(new QueryClient(), {
      queryKey: ["panel", "2026-12-02T09:00:00Z"],
      queryFn: () => fresh.promise,
      persister: persistLocallyAs(persistKey),
    });

    expect(await screen.findByText("at-ten")).toBeTruthy();
    fresh.resolve(["at-nine"]);
    expect(await screen.findByText("at-nine")).toBeTruthy();
    await waitFor(async () => expect(await stored(persistKey)).toEqual(["at-nine"]));
  });

  it("never stores what setQueryData wrote", async () => {
    scopePersistentLocalCache(page);
    const queryClient = new QueryClient();

    queryClient.setQueryData(listKey, ["optimistic"]);
    await settle();

    expect(await stored()).toBeUndefined();
  });

  it("stores a result whose request ended on another organization's page for the organization that made it", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const queryFn = vi.fn(() => slow.promise);
    const request = new QueryClient().fetchQuery(
      appQueryOptions({
        queryKey: listKey,
        queryFn,
        persister: persistLocally,
      }),
    );
    await waitFor(() => expect(queryFn).toHaveBeenCalled());

    scopePersistentLocalCache({ ...page, organizationId: "org-b" });
    slow.resolve(["org-a-dashboard"]);
    await request;
    await settle();

    expect(await stored()).toBeUndefined();
    scopePersistentLocalCache(page);
    expect(await stored()).toEqual(["org-a-dashboard"]);
  });

  it("keeps an organization's result when the query already holds the next organization's", async () => {
    scopePersistentLocalCache(page);
    let organization = "org-a";
    const slowA = deferred<string[]>();
    const queryFn = vi.fn(() =>
      organization === "org-a" ? slowA.promise : Promise.resolve(["org-b-dashboard"]),
    );
    const queryClient = new QueryClient();
    renderList(queryClient, { queryKey: listKey, queryFn, persister: persistLocally });
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));

    // An organization switch: the page moves to org-b and the same query
    // refetches before org-a's request answers.
    await queryClient.cancelQueries();
    organization = "org-b";
    scopePersistentLocalCache({ ...page, organizationId: "org-b" });
    await queryClient.refetchQueries({ type: "active" });
    expect(await screen.findByText("org-b-dashboard")).toBeTruthy();
    slowA.resolve(["org-a-dashboard"]);
    await settle();

    expect(await stored()).toEqual(["org-b-dashboard"]);
    scopePersistentLocalCache(page);
    expect(await stored()).not.toEqual(["org-b-dashboard"]);
  });

  it("stores what fetchCurrentQuery fetched when the page navigates right after", async () => {
    scopePersistentLocalCache(page);
    await visit(["deleted-dashboard"]);

    await fetchCurrentQuery(new QueryClient(), {
      queryKey: listKey,
      queryFn: async () => ["checkout"],
    });
    // A loader redirects from the result: the next navigation unscopes the
    // page until its organization guard runs.
    scopePersistentLocalCache(undefined);
    await settle();

    scopePersistentLocalCache(page);
    expect(await stored()).toEqual(["checkout"]);
  });

  it("stores a result whose page was scoped again to the same user and organization", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery(
      appQueryOptions({
        queryKey: listKey,
        queryFn: () => slow.promise,
        persister: persistLocally,
      }),
    );

    scopePersistentLocalCache(undefined);
    scopePersistentLocalCache({ ...page });
    slow.resolve(["checkout"]);
    await request;

    await waitFor(async () => expect(await stored()).toEqual(["checkout"]));
  });

  it.each([
    { other: { ...page, userId: "user-2" }, name: "user" },
    { other: { ...page, organizationId: "org-b" }, name: "organization" },
    { other: { ...page, build: "build-2" }, name: "build" },
  ])("does not show a result to another $name", async ({ other }) => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);

    scopePersistentLocalCache(other);
    expect(await stored()).toBeUndefined();
  });

  it("forgets a result after a week", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    scopePersistentLocalCache(page);
    await visit(["checkout"]);

    vi.setSystemTime(Date.now() + WEEK_MS - 1);
    expect(await stored()).toEqual(["checkout"]);

    vi.setSystemTime(Date.now() + 2);
    expect(await stored()).toBeUndefined();
  });

  it("leaves the query working when the store fails to open", async () => {
    persistentLocalCacheForTests.useDb(() =>
      Promise.reject(new DOMException("blocked", "InvalidStateError")),
    );
    scopePersistentLocalCache(page);

    renderList(new QueryClient(), {
      queryKey: listKey,
      queryFn: async () => ["api"],
      persister: persistLocally,
    });

    expect(await screen.findByText("api")).toBeTruthy();
    await expect(clearPersistentLocalCache()).resolves.toBeUndefined();
  });
});

describe("a store that never answers", () => {
  it("sends the request without waiting for it", async () => {
    persistentLocalCacheForTests.useDb(() => new Promise(() => {}));
    scopePersistentLocalCache(page);
    const queryFn = vi.fn(async () => ["api"]);

    renderList(new QueryClient(), { queryKey: listKey, queryFn, persister: persistLocally });

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("api", undefined, { timeout: 200 })).toBeTruthy();
  });

  it("lets the query fetch and sign-out finish after a second", async () => {
    persistentLocalCacheForTests.useDb(() => new Promise(() => {}));
    scopePersistentLocalCache(page);

    renderList(new QueryClient(), {
      queryKey: listKey,
      queryFn: async () => ["api"],
      persister: persistLocally,
    });

    expect(await screen.findByText("api", undefined, { timeout: 2000 })).toBeTruthy();
    await expect(clearPersistentLocalCache()).resolves.toBeUndefined();
  });
});

describe("sweepPersistentLocalCache", () => {
  it("removes what any scope stored over a week ago or with another build", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const leftOrganization = { ...page, organizationId: "org-left" };
    const otherBuild = { ...page, organizationId: "org-old-build", build: "build-0" };
    scopePersistentLocalCache(leftOrganization);
    await visit(["left"]);
    scopePersistentLocalCache(otherBuild);
    await visit(["old-build"]);
    vi.setSystemTime(Date.now() + WEEK_MS + 1);
    scopePersistentLocalCache(page);
    await visit(["current"]);

    await sweepPersistentLocalCache(page.build);

    expect(await stored()).toEqual(["current"]);
    const keys = await persistentLocalCacheForTests.storedIds();
    expect(keys).toHaveLength(1);
    expect(keys.some((key) => key.includes("org-left"))).toBe(false);
    expect(keys.some((key) => key.includes("org-old-build"))).toBe(false);
  });
});

describe("another tab of the browser", () => {
  it("turns this tab's cache off and empties it again when it empties the cache", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const otherTab = new BroadcastChannel("everr-persistent-local-cache");

    otherTab.postMessage("cleared");
    await waitFor(() => expect(persistentLocalCacheForTests.isScoped()).toBe(false));
    otherTab.close();

    scopePersistentLocalCache(page);
    await waitFor(async () => expect(await stored()).toBeUndefined());
  });
});

describe("a persisted query on a page without a scope", () => {
  it("does not read a stored result", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    scopePersistentLocalCache(undefined);

    renderList(new QueryClient(), {
      queryKey: listKey,
      queryFn: async () => ["api"],
      persister: persistLocally,
    });

    expect(screen.getByText("loading")).toBeTruthy();
    expect(await screen.findByText("api")).toBeTruthy();
    scopePersistentLocalCache(page);
    expect(await stored()).toEqual(["checkout"]);
  });

  it("does not store its result", async () => {
    await new QueryClient().fetchQuery(
      appQueryOptions({
        queryKey: listKey,
        queryFn: () => ["from-nowhere"],
        persister: persistLocally,
      }),
    );
    await settle();

    scopePersistentLocalCache(page);
    expect(await stored()).toBeUndefined();
  });
});

describe("clearPersistentLocalCache", () => {
  it("removes the results of every user and organization", async () => {
    const other = { build: "build-1", userId: "user-2", organizationId: "org-b" };
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    scopePersistentLocalCache(other);
    await visit(["web"]);

    await clearPersistentLocalCache();

    scopePersistentLocalCache(page);
    expect(await stored()).toBeUndefined();
    scopePersistentLocalCache(other);
    expect(await stored()).toBeUndefined();
  });

  it("stops a request still in flight from storing its result", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery(
      appQueryOptions({
        queryKey: listKey,
        queryFn: () => slow.promise,
        persister: persistLocally,
      }),
    );

    await clearPersistentLocalCache();
    slow.resolve(["checkout"]);
    await request;
    await settle();

    scopePersistentLocalCache(page);
    expect(await stored()).toBeUndefined();
  });

  it("removes a result whose write started while the store was still opening", async () => {
    const opening = deferred<void>();
    persistentLocalCacheForTests.useDb(async () => {
      await opening.promise;
      return openHarnessDb({ name: "still-opening", forceMemory: true });
    });
    scopePersistentLocalCache(page);
    const write = persistentLocalCacheForTests.write(listKey, ["checkout"]);
    await settle();

    const cleared = clearPersistentLocalCache();
    opening.resolve();
    await Promise.all([write, cleared]);

    expect(await persistentLocalCacheForTests.storedIds()).toEqual([]);
  });
});
