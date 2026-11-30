import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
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
}

afterEach(() => {
  expectOrganization(undefined);
  clearPersistentLocalCache();
  vi.unstubAllGlobals();
});

type Visit = (queryClient: QueryClient) => Promise<unknown>;
const dashboards: Visit = (queryClient) => queryClient.ensureQueryData(dashboardListOptions());
const runbooks: Visit = (queryClient) => queryClient.ensureQueryData(runbookListOptions());
const alertRules: Visit = (queryClient) => queryClient.ensureQueryData(alertRuleOptionsOptions());

it.each([
  { list: "dashboards list", read: server.listDashboards, visit: dashboards },
  { list: "runbooks list", read: server.listRunbooks, visit: runbooks },
  { list: "alert rules", read: server.getAlertRuleOptions, visit: alertRules },
])("gives the next visit the $list of the last one, without a request", async (adopter) => {
  browser();
  expectOrganization({ organizationId: "org-a", userId: "user-1" });
  const rows = [{ project: "default", slug: "checkout" }];
  adopter.read.mockResolvedValueOnce(rows);
  await adopter.visit(new QueryClient());
  adopter.read.mockRejectedValue(new Error("the next visit waited for the server"));

  const nextVisit = await adopter.visit(new QueryClient());

  expect(nextVisit).toEqual(rows);
});
