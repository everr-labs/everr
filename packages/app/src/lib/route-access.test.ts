import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { appQueryOptions } from "@everr/ui/lib/query-options";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("@composition/client", () => ({
  productClient: { missingWorkspaceRoute: "/onboarding" },
}));
vi.mock("#app/data/organization-access.ts", () => ({ getActiveOrganizationAccess: vi.fn() }));

import { expectedOrganizationHeaders, expectOrganization } from "./expected-organization";
import { organizationAccessQuery, requireOrganization } from "./route-access";

const listKey = ["dashboards", "list"];

function sessionOf(userId: string, activeOrganizationId: string | null) {
  return {
    user: { id: userId },
    session: { id: `session-of-${userId}`, activeOrganizationId },
  } as Parameters<typeof requireOrganization>[0]["context"]["session"];
}

/** Runs the guard for a session whose organization access is already known. */
function guard(userId: string, organizationId: string | null) {
  const session = sessionOf(userId, organizationId);
  const queryClient = new QueryClient();
  if (organizationId) {
    queryClient.setQueryData(organizationAccessQuery(session).queryKey, {
      status: "available",
      organization: { id: organizationId, metadata: null },
      memberRole: "owner",
      entryRedirect: undefined,
    });
  }
  return requireOrganization({
    context: { session, queryClient },
    location: { href: "/dashboards" },
    search: {},
  });
}

function visit(list: string[]) {
  return new QueryClient().fetchQuery(
    // oxlint-disable-next-line query/exhaustive-deps -- `list` stands for what the server returns, not an input of the query
    appQueryOptions({ queryKey: listKey, queryFn: () => list, persist: true }),
  );
}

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

function browser() {
  const items = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      get length() {
        return items.size;
      },
      key: (index: number) => Array.from(items.keys())[index] ?? null,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    },
  });
  return items;
}

it("gives the page its organization and keeps stored results for the signed-in user", async () => {
  browser();

  await guard("user-1", "org-a");
  await visit(["checkout"]);

  expect(expectedOrganizationHeaders()).toEqual({ "x-everr-expected-organization": "org-a" });
  expect(stored()).toEqual(["checkout"]);
  await guard("user-2", "org-a");
  expect(stored()).toBeUndefined();
  await guard("user-1", "org-b");
  expect(stored()).toBeUndefined();
  await guard("user-1", "org-a");
  expect(stored()).toEqual(["checkout"]);
});

it("stores nothing on a page whose session has no organization", async () => {
  const items = browser();

  await expect(guard("user-1", null)).rejects.toBeDefined();
  await visit(["checkout"]);

  expect(expectedOrganizationHeaders()).toBeUndefined();
  expect(items.size).toBe(0);
});
