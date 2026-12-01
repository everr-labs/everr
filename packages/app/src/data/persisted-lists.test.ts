import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { readActivePersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";

const server = vi.hoisted(() => ({
  listDashboards: vi.fn(),
  listRunbooks: vi.fn(),
  getAlertRuleOptions: vi.fn(),
}));
vi.mock("#app/data/dashboards/server.ts", () => ({ listDashboards: server.listDashboards }));
vi.mock("#app/data/runbooks/server.ts", () => ({ listRunbooks: server.listRunbooks }));
vi.mock("#app/data/alerting/triage/server.ts", () => ({
  getAlertRuleOptions: server.getAlertRuleOptions,
}));

import { expectOrganization } from "#app/lib/expected-organization.ts";
import { alertRuleOptionsOptions } from "./alerting/triage/options";
import { dashboardListOptions } from "./dashboards/options";
import { runbookListOptions } from "./runbooks/options";

/** A browser: the module checks for a window, and IndexedDB comes from fake-indexeddb. */
const browser = () => vi.stubGlobal("window", {});

afterEach(async () => {
  expectOrganization(undefined);
  await clearPersistentLocalCache();
  vi.unstubAllGlobals();
});

type Visit = (queryClient: QueryClient) => Promise<unknown>;
const dashboards: Visit = (queryClient) => queryClient.ensureQueryData(dashboardListOptions());
const runbooks: Visit = (queryClient) => queryClient.ensureQueryData(runbookListOptions());
const alertRules: Visit = (queryClient) => queryClient.ensureQueryData(alertRuleOptionsOptions());

it.each([
  {
    list: "dashboards list",
    read: server.listDashboards,
    visit: dashboards,
    key: dashboardListOptions().queryKey,
  },
  {
    list: "runbooks list",
    read: server.listRunbooks,
    visit: runbooks,
    key: runbookListOptions().queryKey,
  },
  {
    list: "alert rules",
    read: server.getAlertRuleOptions,
    visit: alertRules,
    key: alertRuleOptionsOptions().queryKey,
  },
])("gives the next visit the $list of the last one before the server answers", async (adopter) => {
  browser();
  expectOrganization({ organizationId: "org-a", userId: "user-1" });
  const rows = [{ project: "default", slug: "checkout" }];
  adopter.read.mockResolvedValueOnce(rows);
  await adopter.visit(new QueryClient());
  await vi.waitFor(async () =>
    expect(await readActivePersistentLocalCache(adopter.key)).toEqual(rows),
  );
  adopter.read.mockRejectedValue(new Error("the next visit waited for the server"));

  const nextVisit = await adopter.visit(new QueryClient());

  expect(nextVisit).toEqual(rows);
});
