import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import { readActivePersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";

const server = vi.hoisted(() => ({
  listDashboards: vi.fn(),
  getTelemetryCapabilities: vi.fn(() => new Promise(() => {})),
  listRunbooks: vi.fn(),
  getRunbook: vi.fn(),
}));
vi.mock("#app/data/dashboards/server.ts", () => ({
  listDashboards: server.listDashboards,
  getTelemetryCapabilities: server.getTelemetryCapabilities,
}));
vi.mock("#app/data/runbooks/server.ts", () => ({
  listRunbooks: server.listRunbooks,
  getRunbook: server.getRunbook,
}));

import { expectOrganization } from "#app/lib/expected-organization.ts";
import { dashboardListOptions } from "./dashboards/options";
import { runbookListOptions } from "./runbooks/options";
import { Route as DashboardsIndex } from "../routes/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_previewable/dashboards/index";
import { Route as RunbooksIndex } from "../routes/_authenticated/_organization/_dashboard/_appAccess/_provisioned/_previewable/runbooks/index";

const session = { session: { activeOrganizationId: "org-a" } };
const deleted = { project: "default", slug: "old", name: "Old", folderPath: "" };
const current = { project: "default", slug: "checkout", name: "Checkout", folderPath: "" };

afterEach(async () => {
  expectOrganization(undefined);
  await clearPersistentLocalCache();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Runs a loader the way a page load does, and returns where it redirected. */
async function landing(loader: unknown, queryClient: QueryClient) {
  // The loaders only read these from their arguments.
  const run = loader as (args: object) => Promise<unknown>;
  try {
    await run({ context: { queryClient, session }, deps: { preview: undefined } });
  } catch (thrown) {
    return (thrown as { options: { params?: unknown } }).options.params;
  }
  throw new Error("the loader did not redirect");
}

it.each([
  {
    index: "dashboards",
    loader: DashboardsIndex.options.loader,
    read: server.listDashboards,
    key: dashboardListOptions().queryKey,
  },
  {
    index: "runbooks",
    loader: RunbooksIndex.options.loader,
    read: server.listRunbooks,
    key: runbookListOptions().queryKey,
  },
])("redirects the $index index from the current list, not the stored one", async (index) => {
  vi.stubGlobal("window", {});
  expectOrganization({ organizationId: "org-a", userId: "user-1" });
  index.read.mockResolvedValueOnce([deleted]);
  await landing(index.loader, new QueryClient());
  await vi.waitFor(async () =>
    expect(await readActivePersistentLocalCache(index.key)).toEqual([deleted]),
  );

  // The next page load: the stored list still names a deleted entry.
  index.read.mockResolvedValueOnce([current]);
  const params = await landing(index.loader, new QueryClient());

  expect(params).toEqual({ project: "default", slug: "checkout" });
  await vi.waitFor(async () =>
    expect(await readActivePersistentLocalCache(index.key)).toEqual([current]),
  );
});
