import { localCache } from "@everr/ui/lib/persistent-local-cache";
import { readActivePersistentLocalCache } from "@everr/ui/testing/persistent-local-cache";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

const server = vi.hoisted(() => ({ listDashboards: vi.fn() }));
vi.mock("@composition/client", () => ({
  productClient: { missingWorkspaceRoute: "/welcome" },
}));
vi.mock("#app/data/organization-access.ts", () => ({ getActiveOrganizationAccess: vi.fn() }));
vi.mock("#app/data/dashboards/server.ts", () => ({ listDashboards: server.listDashboards }));

import { dashboardListOptions } from "#app/data/dashboards/options.ts";
import { expectedOrganizationHeaders, expectOrganization } from "./expected-organization";
import { organizationAccessQuery, requireOrganization } from "./route-access";

type Session = Parameters<typeof requireOrganization>[0]["context"]["session"];

const dashboard = (name: string) => ({
  project: "default",
  slug: name.toLowerCase(),
  name,
  folderPath: "",
});
const neverAnswers = () => new Promise(() => {});

function Dashboards() {
  const { data } = useQuery(dashboardListOptions());
  return <p>{data ? data.map((row) => row.name).join(", ") : "No list yet"}</p>;
}

/**
 * Opens a page as a fresh load does: a new query cache, the root guard that
 * forgets the organization, then the organization guard for `/dashboards`.
 * `/welcome` reads the same list without an organization.
 */
function open(path: "/dashboards" | "/welcome", userId: string, organizationId: string) {
  const session = {
    user: { id: userId },
    session: { id: `session-of-${userId}`, activeOrganizationId: organizationId },
  } as Session;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(organizationAccessQuery(session).queryKey, {
    status: "available",
    organization: { id: organizationId, name: "Acme", metadata: null },
    memberRole: "owner",
    entryRedirect: undefined,
  });
  const rootRoute = createRootRoute({ beforeLoad: () => expectOrganization(undefined) });
  const organizationRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "_organization",
    beforeLoad: ({ location }) =>
      requireOrganization({ context: { session, queryClient }, location, search: {} }),
  });
  const dashboardsRoute = createRoute({
    getParentRoute: () => organizationRoute,
    path: "/dashboards",
    loader: () => queryClient.ensureQueryData(dashboardListOptions()),
    component: Dashboards,
  });
  const welcomeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/welcome",
    component: Dashboards,
  });
  cleanup();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider
        router={createRouter({
          routeTree: rootRoute.addChildren([
            organizationRoute.addChildren([dashboardsRoute]),
            welcomeRoute,
          ]),
          history: createMemoryHistory({ initialEntries: [path] }),
        })}
      />
    </QueryClientProvider>,
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Waits until the list the open page fetched is stored. */
const storedList = () =>
  waitFor(async () =>
    expect(await readActivePersistentLocalCache(dashboardListOptions().queryKey)).toBeDefined(),
  );

afterEach(async () => {
  server.listDashboards.mockReset();
  expectOrganization(undefined);
  await localCache.clear();
});

it("opens an organization page with the list of the last visit, before the server answers", async () => {
  server.listDashboards.mockResolvedValue([dashboard("Checkout")]);
  open("/dashboards", "user-1", "org-a");
  expect(await screen.findByText("Checkout")).toBeInTheDocument();
  await storedList();

  server.listDashboards.mockImplementation(neverAnswers);
  open("/dashboards", "user-1", "org-a");

  // The loader and the first render both got the stored list.
  expect(await screen.findByText("Checkout")).toBeInTheDocument();
  expect(expectedOrganizationHeaders()).toEqual({ "x-everr-expected-organization": "org-a" });
});

it.each([
  { visitor: "another organization", userId: "user-1", organizationId: "org-b" },
  { visitor: "another user", userId: "user-2", organizationId: "org-a" },
])("does not show the list to $visitor", async ({ userId, organizationId }) => {
  server.listDashboards.mockResolvedValue([dashboard("Checkout")]);
  open("/dashboards", "user-1", "org-a");
  expect(await screen.findByText("Checkout")).toBeInTheDocument();
  await storedList();

  server.listDashboards.mockImplementation(neverAnswers);
  open("/dashboards", userId, organizationId);
  await settle();

  expect(screen.queryByText("Checkout")).toBeNull();
});

it("reads and stores nothing on a page without an organization", async () => {
  server.listDashboards.mockResolvedValue([dashboard("Checkout")]);
  open("/dashboards", "user-1", "org-a");
  expect(await screen.findByText("Checkout")).toBeInTheDocument();
  await storedList();

  server.listDashboards.mockResolvedValue([dashboard("Welcome")]);
  open("/welcome", "user-1", "org-a");

  expect(screen.queryByText("Checkout")).toBeNull();
  expect(await screen.findByText("Welcome")).toBeInTheDocument();
  expect(expectedOrganizationHeaders()).toBeUndefined();

  server.listDashboards.mockImplementation(neverAnswers);
  open("/dashboards", "user-1", "org-a");
  expect(await screen.findByText("Checkout")).toBeInTheDocument();
  await storedList();
});
