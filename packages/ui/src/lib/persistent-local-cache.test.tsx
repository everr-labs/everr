import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  QueryObserver,
  type UseQueryOptions,
  useQuery,
} from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { clearPersistentLocalCache, scopePersistentLocalCache } from "./persistent-local-cache";
import { appQueryOptions } from "./query-options";

const page = { build: "build-1", userId: "user-1", organizationId: "org-a" };
const listKey = ["dashboards", "list"];
const never = () => new Promise<string[]>(() => {});
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearPersistentLocalCache();
  localStorage.clear();
});

function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: settle };
}

/** One visit: a page that fetches the list and so stores it. */
function visit(list: string[], queryKey: QueryKey = listKey) {
  return new QueryClient().fetchQuery(
    // oxlint-disable-next-line query/exhaustive-deps -- `list` stands for what the server returns, not an input of the query
    appQueryOptions({ queryKey, queryFn: () => list, persist: true }),
  );
}

/** What the next visit starts with, before any request. */
function stored(queryKey: QueryKey = listKey) {
  return new QueryObserver(
    new QueryClient(),
    appQueryOptions({ queryKey, queryFn: never, persist: true }),
  ).getCurrentResult().data;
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
  it("shows the stored result on the first render, then the fetched one", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout", "web"]);
    const fresh = deferred<string[]>();

    renderList(
      new QueryClient(),
      appQueryOptions({ queryKey: listKey, queryFn: () => fresh.promise, persist: true }),
    );

    expect(screen.getByText("checkout, web")).toBeTruthy();

    fresh.resolve(["api", "web"]);

    expect(await screen.findByText("api, web")).toBeTruthy();
    expect(stored()).toEqual(["api", "web"]);
  });

  it("gives a loader the stored result without a request", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryFn = vi.fn(never);

    const list = await new QueryClient().ensureQueryData(
      appQueryOptions({ queryKey: listKey, queryFn, persist: true }),
    );

    expect(list).toEqual(["checkout"]);
    expect(queryFn).not.toHaveBeenCalled();
  });

  it("fetches for a reader that asks for fetched data", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);

    const list = await new QueryClient().fetchQuery(
      appQueryOptions({
        queryKey: listKey,
        queryFn: () => ["api"],
        staleTime: Number.POSITIVE_INFINITY,
        persist: true,
      }),
    );

    expect(list).toEqual(["api"]);
  });

  it.each([Number.POSITIVE_INFINITY, "static"] as const)(
    "fetches a stored result on mount with staleTime %s, then keeps to that staleTime",
    async (staleTime) => {
      scopePersistentLocalCache(page);
      await visit(["checkout"]);
      const queryClient = new QueryClient();
      const queryFn = vi.fn(async () => ["api"]);
      const options = appQueryOptions({ queryKey: listKey, queryFn, staleTime, persist: true });

      const first = renderList(queryClient, options);
      expect(await screen.findByText("api")).toBeTruthy();
      first.unmount();
      renderList(queryClient, options);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(queryFn).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { clientStaleTime: 60_000, requests: 1 },
    { clientStaleTime: 0, requests: 2 },
  ])(
    "keeps the client's staleTime of $clientStaleTime ms for a query that sets none",
    async ({ clientStaleTime, requests }) => {
      scopePersistentLocalCache(page);
      await visit(["checkout"]);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { staleTime: clientStaleTime } },
      });
      const queryFn = vi.fn(async () => ["api"]);
      const options = appQueryOptions({ queryKey: listKey, queryFn, persist: true });

      const first = renderList(queryClient, options);
      expect(await screen.findByText("api")).toBeTruthy();
      first.unmount();
      renderList(queryClient, options);

      await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(requests));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(queryFn).toHaveBeenCalledTimes(requests);
    },
  );

  it("stores an empty result, so an empty page is remembered as empty", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    await visit([]);

    expect(stored()).toEqual([]);
  });

  it("never stores what setQueryData wrote", async () => {
    scopePersistentLocalCache(page);
    const queryClient = new QueryClient();
    const options = appQueryOptions({ queryKey: listKey, queryFn: never, persist: true });

    queryClient.setQueryData(options.queryKey, ["optimistic"]);

    expect(stored()).toBeUndefined();
  });

  it("does not store a result whose request started on another page scope", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery(
      appQueryOptions({ queryKey: listKey, queryFn: () => slow.promise, persist: true }),
    );

    scopePersistentLocalCache({ ...page, organizationId: "org-b" });
    slow.resolve(["org-a-dashboard"]);
    await request;

    expect(stored()).toBeUndefined();
    scopePersistentLocalCache(page);
    expect(stored()).toBeUndefined();
  });

  it("stores a result whose page was scoped again to the same user and organization", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery(
      appQueryOptions({ queryKey: listKey, queryFn: () => slow.promise, persist: true }),
    );

    scopePersistentLocalCache(undefined);
    scopePersistentLocalCache({ ...page });
    slow.resolve(["checkout"]);
    await request;

    expect(stored()).toEqual(["checkout"]);
  });

  it.each([
    { other: { ...page, userId: "user-2" }, name: "user" },
    { other: { ...page, organizationId: "org-b" }, name: "organization" },
    { other: { ...page, build: "build-2" }, name: "build" },
  ])("does not show a result to another $name", async ({ other }) => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);

    scopePersistentLocalCache(other);
    expect(stored()).toBeUndefined();

    scopePersistentLocalCache(page);
    expect(stored()).toEqual(["checkout"]);
  });
});

describe("a persisted query on a page without a scope", () => {
  it("reads and writes nothing", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    scopePersistentLocalCache(undefined);
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const queryClient = new QueryClient();
    const options = appQueryOptions({ queryKey: listKey, queryFn: () => ["api"], persist: true });

    renderList(queryClient, options);

    expect(screen.getByText("loading")).toBeTruthy();
    expect(await screen.findByText("api")).toBeTruthy();
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    scopePersistentLocalCache(page);
    expect(stored()).toEqual(["checkout"]);
  });

  it("does not store a result that arrives after the page got a scope", async () => {
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery(
      appQueryOptions({ queryKey: listKey, queryFn: () => slow.promise, persist: true }),
    );

    scopePersistentLocalCache(page);
    slow.resolve(["from-nowhere"]);
    await request;

    expect(stored()).toBeUndefined();
  });
});

describe("a shared entry", () => {
  const services = (timeRange: string, queryFn: () => Promise<string[]> | string[]) =>
    appQueryOptions({
      queryKey: ["services", timeRange],
      queryFn,
      persist: { shared: ["services"] },
    });
  const startOf = (timeRange: string) =>
    new QueryObserver(new QueryClient(), services(timeRange, never)).getCurrentResult().data;

  it("serves every query key that names it", async () => {
    scopePersistentLocalCache(page);
    await new QueryClient().fetchQuery(services("now-1h", () => ["api", "web"]));

    expect(startOf("now-1d")).toEqual(["api", "web"]);
  });

  it("is not replaced by an empty list", async () => {
    scopePersistentLocalCache(page);
    await new QueryClient().fetchQuery(services("now-1h", () => ["api"]));
    await new QueryClient().fetchQuery(services("now-5m", () => []));

    expect(startOf("now-1d")).toEqual(["api"]);
  });

  it("ignores a stored value that is not a list", async () => {
    scopePersistentLocalCache(page);
    await new QueryClient().fetchQuery(
      appQueryOptions({ queryKey: ["services"], queryFn: () => ({ total: 2 }), persist: true }),
    );

    expect(startOf("now-1d")).toBeUndefined();
  });
});

describe("what the cache keeps", () => {
  it("forgets a result after a week", async () => {
    vi.useFakeTimers();
    scopePersistentLocalCache(page);
    await visit(["checkout"]);

    vi.advanceTimersByTime(WEEK_MS - 1);
    expect(stored()).toEqual(["checkout"]);

    vi.advanceTimersByTime(2);
    expect(stored()).toBeUndefined();
  });

  it("keeps the 200 most recent results", async () => {
    vi.useFakeTimers();
    scopePersistentLocalCache(page);
    for (let index = 0; index <= 200; index++) {
      await visit([String(index)], ["list", index]);
      vi.advanceTimersByTime(1);
    }

    expect(stored(["list", 0])).toBeUndefined();
    expect(stored(["list", 1])).toEqual(["1"]);
    expect(stored(["list", 200])).toEqual(["200"]);
  });

  it("drops the oldest results over a million characters, across scopes", async () => {
    vi.useFakeTimers();
    const big = ["x".repeat(150_000)];
    for (let index = 0; index < 7; index++) {
      scopePersistentLocalCache({ ...page, organizationId: `org-${index}` });
      await visit(big);
      vi.advanceTimersByTime(1);
    }

    scopePersistentLocalCache({ ...page, organizationId: "org-0" });
    expect(stored()).toBeUndefined();
    scopePersistentLocalCache({ ...page, organizationId: "org-1" });
    expect(stored()).toEqual(big);
    scopePersistentLocalCache({ ...page, organizationId: "org-6" });
    expect(stored()).toEqual(big);
  });

  it("does not store a result over 200,000 characters", async () => {
    scopePersistentLocalCache(page);
    await visit(["x".repeat(200_000)]);

    expect(stored()).toBeUndefined();

    await visit(["x".repeat(199_000)]);
    expect(stored()).toEqual(["x".repeat(199_000)]);
  });

  it("reads a corrupt item as nothing, and stores over it", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    for (let index = 0; index < localStorage.length; index++) {
      localStorage.setItem(localStorage.key(index) ?? "", "{not json");
    }

    expect(stored()).toBeUndefined();

    await visit(["api"]);
    expect(stored()).toEqual(["api"]);
  });

  it("makes room and stores when storage is full", async () => {
    vi.useFakeTimers();
    scopePersistentLocalCache(page);
    await visit(["expired"], ["old"]);
    vi.advanceTimersByTime(WEEK_MS + 1);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    await visit(["checkout"]);

    expect(setItem).toHaveBeenCalledTimes(2);
    expect(stored()).toEqual(["checkout"]);
    expect(localStorage.length).toBe(1);
  });

  it("leaves the query working when storage throws", async () => {
    scopePersistentLocalCache(page);
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "key").mockImplementation(blocked);

    renderList(
      new QueryClient(),
      appQueryOptions({ queryKey: listKey, queryFn: () => ["api"], persist: true }),
    );

    expect(await screen.findByText("api")).toBeTruthy();
    expect(() => clearPersistentLocalCache()).not.toThrow();
  });
});

describe("clearPersistentLocalCache", () => {
  it("removes the results of every scope and leaves other storage alone", async () => {
    const other = { build: "build-0", userId: "user-2", organizationId: "org-b" };
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    scopePersistentLocalCache(other);
    await visit(["web"]);
    localStorage.setItem("theme", "dark");

    clearPersistentLocalCache();

    scopePersistentLocalCache(page);
    expect(stored()).toBeUndefined();
    scopePersistentLocalCache(other);
    expect(stored()).toBeUndefined();
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(localStorage.length).toBe(1);
  });

  it("stops a request still in flight from storing its result", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery(
      appQueryOptions({ queryKey: listKey, queryFn: () => slow.promise, persist: true }),
    );

    clearPersistentLocalCache();
    slow.resolve(["checkout"]);
    await request;

    scopePersistentLocalCache(page);
    expect(stored()).toBeUndefined();
  });
});
