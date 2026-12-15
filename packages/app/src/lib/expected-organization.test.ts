import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { readActivePersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import { QueryClient } from "@tanstack/react-query";
import * as z from "zod";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { expectedOrganizationHeaders, expectOrganization } from "./expected-organization";

const listKey = ["dashboards", "list"];
const listSchema = z.array(z.string());
const userInOrgA = { organizationId: "org-a", userId: "user-1" };

/** A browser: the module checks for a window, and IndexedDB comes from fake-indexeddb. */
const browser = () => vi.stubGlobal("window", {});

/** One visit: a page that fetches the list, which stores it when the page has a scope. */
function visit(list: string[]) {
  return new QueryClient().fetchQuery(
    // oxlint-disable-next-line query/exhaustive-deps -- `list` stands for what the server returns, not an input of the query
    appQueryOptions({
      queryKey: listKey,
      queryFn: () => list,
      persister: localCache.persister(listSchema),
    }),
  );
}

const stored = () => readActivePersistentLocalCache(listKey);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

afterEach(async () => {
  expectOrganization(undefined);
  await localCache.clear();
  vi.unstubAllGlobals();
});

describe("expectOrganization in the browser", () => {
  it("names the organization on requests and keeps stored results for its user", async () => {
    browser();

    expectOrganization(userInOrgA);
    await visit(["checkout"]);

    expect(expectedOrganizationHeaders()).toEqual({ "x-everr-expected-organization": "org-a" });
    await vi.waitFor(async () => expect(await stored()).toEqual(["checkout"]));
  });

  it.each([
    { name: "organization", other: { organizationId: "org-b", userId: "user-1" } },
    { name: "user", other: { organizationId: "org-a", userId: "user-2" } },
  ])("shows a page of another $name nothing that was stored", async ({ other }) => {
    browser();
    expectOrganization(userInOrgA);
    await visit(["checkout"]);
    await vi.waitFor(async () => expect(await stored()).toEqual(["checkout"]));

    expectOrganization(other);

    expect(await stored()).toBeUndefined();
  });

  it("reads and stores nothing until a guard names an organization", async () => {
    browser();
    expectOrganization(userInOrgA);
    await visit(["checkout"]);
    await vi.waitFor(async () => expect(await stored()).toEqual(["checkout"]));

    expectOrganization(undefined);

    expect(expectedOrganizationHeaders()).toBeUndefined();
    expect(await visit(["web"])).toEqual(["web"]);
    await settle();
    expectOrganization(userInOrgA);
    expect(await stored()).toEqual(["checkout"]);
  });
});

describe("expectOrganization on the server", () => {
  it("does nothing, because every request shares the module", async () => {
    expectOrganization(userInOrgA);

    expect(expectedOrganizationHeaders()).toBeUndefined();
    await visit(["checkout"]);
    await settle();
    browser();
    expectOrganization(userInOrgA);
    expect(await stored()).toBeUndefined();
  });
});
