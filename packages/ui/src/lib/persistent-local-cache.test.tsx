import "fake-indexeddb/auto";
import {
  hashKey,
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  type UseQueryOptions,
  useQuery,
} from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  activePersister,
  clearPersistentLocalCache,
  persistLocally,
  scopePersistentLocalCache,
} from "./persistent-local-cache";

const page = { build: "build-1", userId: "user-1", organizationId: "org-a" };
const listKey = ["dashboards", "list"];
const never = () => new Promise<string[]>(() => {});
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await clearPersistentLocalCache();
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
  return activePersister()?.retrieveQuery(hashKey(queryKey));
}

/** Lets a scheduled write land, for checks that nothing was stored. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** One visit: a page that fetches the list, which stores it. */
async function visit(list: unknown, queryKey: QueryKey = listKey) {
  // oxlint-disable-next-line query/exhaustive-deps -- `list` stands for what the server returns, not an input of the query
  await new QueryClient().fetchQuery({ queryKey, queryFn: () => list, persister: persistLocally });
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
  it("shows the stored result while it fetches a stale one, then the fetched one", async () => {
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

  it("does not fetch a stored result that is still fresh", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryFn = vi.fn(never);

    renderList(new QueryClient(), {
      queryKey: listKey,
      queryFn,
      staleTime: 60_000,
      persister: persistLocally,
    });

    expect(await screen.findByText("checkout")).toBeTruthy();
    await settle();
    expect(queryFn).not.toHaveBeenCalled();
  });

  it("gives a loader the stored result without a request", async () => {
    scopePersistentLocalCache(page);
    await visit(["checkout"]);
    const queryFn = vi.fn(never);

    const list = await new QueryClient().ensureQueryData({
      queryKey: listKey,
      queryFn,
      persister: persistLocally,
    });

    expect(list).toEqual(["checkout"]);
    expect(queryFn).not.toHaveBeenCalled();
  });

  it("keeps a Date a Date", async () => {
    scopePersistentLocalCache(page);
    const startedAt = new Date("2026-11-30T10:00:00Z");

    await visit({ startedAt }, ["run"]);

    expect(await stored(["run"])).toEqual({ startedAt });
  });

  it("never stores what setQueryData wrote", async () => {
    scopePersistentLocalCache(page);
    const queryClient = new QueryClient();

    queryClient.setQueryData(listKey, ["optimistic"]);
    await settle();

    expect(await stored()).toBeUndefined();
  });

  it("does not store a result whose request ended on another organization's page", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery({
      queryKey: listKey,
      queryFn: () => slow.promise,
      persister: persistLocally,
    });

    scopePersistentLocalCache({ ...page, organizationId: "org-b" });
    slow.resolve(["org-a-dashboard"]);
    await request;
    await settle();

    scopePersistentLocalCache(page);
    expect(await stored()).toBeUndefined();
  });

  it("stores a result whose page was scoped again to the same user and organization", async () => {
    scopePersistentLocalCache(page);
    const slow = deferred<string[]>();
    const request = new QueryClient().fetchQuery({
      queryKey: listKey,
      queryFn: () => slow.promise,
      persister: persistLocally,
    });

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

  it("leaves the query working when IndexedDB fails", async () => {
    scopePersistentLocalCache(page);
    const blocked = () => {
      throw new DOMException("blocked", "InvalidStateError");
    };
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(blocked);
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(blocked);
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(blocked);
    vi.spyOn(IDBObjectStore.prototype, "clear").mockImplementation(blocked);

    renderList(new QueryClient(), {
      queryKey: listKey,
      queryFn: async () => ["api"],
      persister: persistLocally,
    });

    expect(await screen.findByText("api")).toBeTruthy();
    await expect(clearPersistentLocalCache()).resolves.toBeUndefined();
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
    await new QueryClient().fetchQuery({
      queryKey: listKey,
      queryFn: () => ["from-nowhere"],
      persister: persistLocally,
    });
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
    const request = new QueryClient().fetchQuery({
      queryKey: listKey,
      queryFn: () => slow.promise,
      persister: persistLocally,
    });

    await clearPersistentLocalCache();
    slow.resolve(["checkout"]);
    await request;
    await settle();

    scopePersistentLocalCache(page);
    expect(await stored()).toBeUndefined();
  });
});
