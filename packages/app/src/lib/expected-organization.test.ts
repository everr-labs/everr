import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { expectedOrganizationHeaders, expectOrganization } from "./expected-organization";

const listKey = ["dashboards", "list"];
const userInOrgA = { organizationId: "org-a", userId: "user-1" };

function browser() {
  const items = new Map<string, string>();
  const localStorage = {
    get length() {
      return items.size;
    },
    key: (index: number) => Array.from(items.keys())[index] ?? null,
    getItem: vi.fn((key: string) => items.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void items.set(key, value)),
    removeItem: (key: string) => void items.delete(key),
  };
  vi.stubGlobal("window", { localStorage });
  return localStorage;
}

/** One visit: a page that fetches the list and so stores it, when the page has a scope. */
function visit(list: string[]) {
  return new QueryClient().fetchQuery(
    // oxlint-disable-next-line query/exhaustive-deps -- `list` stands for what the server returns, not an input of the query
    appQueryOptions({ queryKey: listKey, queryFn: () => list, persist: true }),
  );
}

/** What the next visit starts with, before any request. */
function stored() {
  return new QueryObserver(
    new QueryClient(),
    appQueryOptions({
      queryKey: listKey,
      queryFn: () => new Promise<string[]>(() => {}),
      persist: true,
    }),
  ).getCurrentResult().data;
}

afterEach(() => {
  expectOrganization(undefined);
  clearPersistentLocalCache();
  vi.unstubAllGlobals();
});

describe("expectOrganization in the browser", () => {
  it("names the organization on requests and keeps stored results for its user", async () => {
    browser();

    expectOrganization(userInOrgA);
    await visit(["checkout"]);

    expect(expectedOrganizationHeaders()).toEqual({ "x-everr-expected-organization": "org-a" });
    expect(stored()).toEqual(["checkout"]);
  });

  it.each([
    { name: "organization", other: { organizationId: "org-b", userId: "user-1" } },
    { name: "user", other: { organizationId: "org-a", userId: "user-2" } },
  ])("shows a page of another $name nothing that was stored", async ({ other }) => {
    browser();
    expectOrganization(userInOrgA);
    await visit(["checkout"]);

    expectOrganization(other);

    expect(stored()).toBeUndefined();
  });

  it("reads and stores nothing until a guard names an organization", async () => {
    const localStorage = browser();
    expectOrganization(userInOrgA);
    await visit(["checkout"]);
    localStorage.getItem.mockClear();
    localStorage.setItem.mockClear();

    expectOrganization(undefined);

    expect(expectedOrganizationHeaders()).toBeUndefined();
    expect(stored()).toBeUndefined();
    await visit(["web"]);
    expect(localStorage.getItem).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
    expectOrganization(userInOrgA);
    expect(stored()).toEqual(["checkout"]);
  });
});

describe("expectOrganization on the server", () => {
  it("does nothing, because every request shares the module", async () => {
    expectOrganization(userInOrgA);

    expect(expectedOrganizationHeaders()).toBeUndefined();
    // A storage to watch: with a scope, the visit below would read and write it.
    const localStorage = browser();
    await visit(["checkout"]);
    expect(stored()).toBeUndefined();
    expect(localStorage.getItem).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });
});
