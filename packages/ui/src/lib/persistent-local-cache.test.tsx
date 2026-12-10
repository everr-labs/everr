import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import "../testing/persistent-local-cache";
import { localCache, scopeLocalCache } from "./persistent-local-cache";
import { appQueryOptions } from "./query-options";

const page = { userId: "user-1", organizationId: "org-a" };
const listKey = ["dashboards", "list"];
const List = z.array(z.string());

afterEach(async () => {
  vi.unstubAllEnvs();
  await localCache.clear();
});

const stored = () => localCache.get(listKey, List);

function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: settle };
}

function Dashboards({ fetched }: { fetched: Promise<string[]> }) {
  const { data } = useQuery(
    // oxlint-disable-next-line query/exhaustive-deps -- `fetched` stands for what the server returns, not an input of the query
    appQueryOptions({
      queryKey: listKey,
      queryFn: () => fetched,
      persister: localCache.persister(List),
    }),
  );
  return <p>{data ? data.join(", ") : "loading"}</p>;
}

describe("a page scoped to a user and an organization", () => {
  it("starts a persisted query from its stored result, then shows the fetched one", async () => {
    scopeLocalCache(page);
    await localCache.set(listKey, ["stored"]);
    const answer = deferred<string[]>();

    render(
      <QueryClientProvider client={new QueryClient()}>
        <Dashboards fetched={answer.promise} />
      </QueryClientProvider>,
    );

    await screen.findByText("stored");
    answer.resolve(["fetched"]);
    await screen.findByText("fetched");
    await waitFor(async () => expect(await stored()).toEqual(["fetched"]));
  });

  it("keeps each organization's results apart", async () => {
    scopeLocalCache(page);
    await localCache.set(listKey, ["org-a"]);

    scopeLocalCache({ ...page, organizationId: "org-b" });
    expect(await stored()).toBeUndefined();

    scopeLocalCache(page);
    expect(await stored()).toEqual(["org-a"]);
  });

  it("keeps each user's results apart", async () => {
    scopeLocalCache(page);
    await localCache.set(listKey, ["user-1"]);

    scopeLocalCache({ ...page, userId: "user-2" });
    expect(await stored()).toBeUndefined();
  });

  it("keeps each time zone's results apart", async () => {
    vi.stubEnv("TZ", "Europe/Rome");
    scopeLocalCache(page);
    await localCache.set(listKey, ["rome"]);

    vi.stubEnv("TZ", "America/New_York");
    scopeLocalCache(page);
    expect(await stored()).toBeUndefined();

    vi.stubEnv("TZ", "Europe/Rome");
    scopeLocalCache(page);
    expect(await stored()).toEqual(["rome"]);
  });

  it("never shows a stored result that no longer fits its query's schema", async () => {
    scopeLocalCache(page);
    await localCache.set(listKey, [{ name: "stored by an older release" }]);
    const answer = deferred<string[]>();

    render(
      <QueryClientProvider client={new QueryClient()}>
        <Dashboards fetched={answer.promise} />
      </QueryClientProvider>,
    );

    await waitFor(async () => expect(await localCache.get(listKey, z.unknown())).toBeUndefined());
    expect(screen.getByText("loading")).toBeInTheDocument();
    answer.resolve(["fetched"]);
    await screen.findByText("fetched");
  });

  it("reads nothing without a scope", async () => {
    scopeLocalCache(page);
    await localCache.set(listKey, ["stored"]);

    scopeLocalCache(undefined);
    expect(await stored()).toBeUndefined();
  });
});

it("removes the database of earlier releases when a page is first scoped", async () => {
  const legacy = indexedDB.open("everr-persistent-local-cache");
  await new Promise((resolve) => {
    legacy.onsuccess = resolve;
  });
  legacy.result.close();
  // A fresh module, as on a page load: earlier tests already scoped this one.
  vi.resetModules();
  const fresh = await import("./persistent-local-cache");

  fresh.scopeLocalCache(page);

  await waitFor(async () => {
    const names = (await indexedDB.databases()).map((db) => db.name);
    expect(names).not.toContain("everr-persistent-local-cache");
  });
});

it("scopes a page when the browser refuses to delete the database of earlier releases", async () => {
  const refuse = vi.spyOn(indexedDB, "deleteDatabase").mockImplementation(() => {
    throw new DOMException("Storage is blocked", "SecurityError");
  });
  vi.resetModules();
  const fresh = await import("./persistent-local-cache");

  expect(() => fresh.scopeLocalCache(page)).not.toThrow();
  expect(refuse).toHaveBeenCalled();
  refuse.mockRestore();
});
