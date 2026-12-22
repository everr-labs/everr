import { getActiveOrgPolicy } from "@everr/app/data/product";
import { resetRouteAccess } from "@everr/app/lib/route-access-cache";
import { productRouteFiles, sharedRouteModules } from "@everr/app/testing/routes";
import { fakeExploreBackend } from "@everr/telemetry-explorer/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createFileRoute,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  session: {
    user: { id: "user" },
    session: { activeOrganizationId: "org" as string | null },
  } as {
    user: { id: string };
    session: { activeOrganizationId: string | null };
  } | null,
  createdOrganizationId: null as string | null,
  ready: true,
  suspended: false,
  member: true,
  accessError: null as Error | null,
  membershipReads: vi.fn(),
  setActive: vi.fn(async ({ organizationId }: { organizationId: string }) => {
    if (state.session) state.session.session.activeOrganizationId = organizationId;
    return { error: null };
  }),
  load: vi.fn(),
}));
vi.mock("@everr/app/identity/client", () => ({
  authClient: {
    useListOrganizations: () => ({
      data: [
        { id: "org", name: "Projects" },
        { id: "client", name: "Projects" },
      ],
    }),
    organization: { setActive: state.setActive },
  },
}));
vi.mock("@everr/app/data/organization-access", () => ({
  getActiveOrganizationAccess: vi.fn(async () => {
    state.membershipReads();
    if (state.accessError) throw state.accessError;
    return state.member
      ? {
          status: "available",
          organization: {
            id: state.session?.session.activeOrganizationId,
            metadata: JSON.stringify({ clickhouseReady: state.ready }),
          },
          entryRedirect:
            state.createdOrganizationId === "org" ? { to: "/organization-setup" } : undefined,
        }
      : { status: "missing" };
  }),
}));
vi.mock("@everr/app/data/product", () => ({
  getActiveOrgPolicy: vi.fn(async () => ({
    access: state.suspended ? "suspended" : "enabled",
  })),
}));

const sourceModule = (path: string) => new URL(path, import.meta.url).pathname;
const guards = new Set([
  sharedRouteModules.authenticated,
  sharedRouteModules.organization,
  sharedRouteModules.dashboard,
  sharedRouteModules.access,
  sharedRouteModules.provisioned,
  sharedRouteModules.signedIn,
  sourceModule("../../routes/_welcome/_signedIn/_organization.tsx"),
]);
for (const path of [
  ...productRouteFiles,
  ...Object.keys(import.meta.glob("../../routes/**/*.{ts,tsx}")).map(
    (path) => new URL(path, import.meta.url).pathname,
  ),
]) {
  if (guards.has(path)) continue;
  vi.doMock(path, () => ({
    Route:
      path === sharedRouteModules.root
        ? createRootRoute({
            beforeLoad: () => ({
              session: state.session,
            }),
          })
        : createFileRoute()({
            staticData: path === sharedRouteModules.device ? { authEntry: "/auth/sign-up" } : {},
            loader: ({ context }) =>
              state.load(path, (context as { organization?: { id: string } }).organization),
          }),
  }));
}
// Keep the real preview guard and recovery UI without mounting the app shell.
vi.doMock(sharedRouteModules.dashboardLayout, () => ({ DashboardLayout: Outlet }));
const { routeTree } = await import("@composition/routes");

beforeEach(() => {
  state.session = {
    user: { id: "user" },
    session: { activeOrganizationId: "org" },
  };
  state.createdOrganizationId = null;
  state.member = true;
  state.accessError = null;
  state.ready = true;
  state.suspended = false;
  vi.clearAllMocks();
});
async function open(href: string) {
  const router = createRouter({
    routeTree,
    context: { queryClient: new QueryClient(), explore: fakeExploreBackend() },
    history: createMemoryHistory({ initialEntries: [href] }),
  });
  await router.load();
  return router;
}

it.each(["", "&previewOrg=org"])(
  "opens the active organization's preview with target %j",
  async (target) => {
    await open(`/dashboards?preview=pr-1${target}`);
    expect(state.load).toHaveBeenCalledWith(
      sharedRouteModules.dashboards,
      expect.objectContaining({ id: "org" }),
    );
    expect(state.setActive).not.toHaveBeenCalled();
  },
);

it("keeps a numeric PR preview name as a string in the intended organization", async () => {
  const router = await open("/dashboards?preview=%22123%22&previewOrg=org");
  expect(router.state.location.search).toMatchObject({ preview: "123", previewOrg: "org" });
  expect(state.load).toHaveBeenCalledWith(
    sharedRouteModules.dashboards,
    expect.objectContaining({ id: "org" }),
  );
});

async function openMismatchedPreview(organizationId: string, preview = "pr-1") {
  const router = await open(`/dashboards?preview=${preview}&previewOrg=${organizationId}`);
  render(
    <QueryClientProvider client={router.options.context.queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("This preview belongs to another organization")).toBeVisible();
  expect(state.setActive).not.toHaveBeenCalled();
  expect(state.load.mock.calls.some(([path]) => path === sharedRouteModules.dashboards)).toBe(
    false,
  );
  return router;
}

it("blocks a numeric PR preview until the user switches organizations", async () => {
  await openMismatchedPreview("client", "%22123%22");
  expect(screen.getByRole("button", { name: "Switch to Projects" })).toBeVisible();
});

it("loads the same-named preview only after an explicit switch to its organization", async () => {
  const router = await openMismatchedPreview("client");
  await userEvent.click(screen.getByRole("button", { name: "Switch to Projects" }));
  expect(state.setActive).toHaveBeenCalledWith({ organizationId: "client" });
  await waitFor(() =>
    expect(state.load).toHaveBeenCalledWith(
      sharedRouteModules.dashboards,
      expect.objectContaining({ id: "client" }),
    ),
  );
  expect(router.state.location.search).toMatchObject({ preview: "pr-1", previewOrg: "client" });
  expect(screen.queryByText("This preview belongs to another organization")).toBeNull();
});

it("offers no switch to a preview organization outside the user's memberships", async () => {
  await openMismatchedPreview("unknown");
  expect(screen.queryByRole("button", { name: /Switch to/ })).toBeNull();
  expect(screen.getByRole("link", { name: "Back to app" })).toBeVisible();
});

it("blocks data loaders and preserves the entire destination for pending organizations", async () => {
  state.ready = false;
  const router = await open("/logs?service=api#results");
  expect(router.state.location.pathname).toBe("/organization-pending");
  expect(router.state.location.search.returnTo).toBe("/logs?service=api#results");
  expect(state.load.mock.calls.some(([path]) => path === sharedRouteModules.logs)).toBe(false);
});
it("redirects suspended organizations before loading telemetry", async () => {
  state.suspended = true;
  const router = await open("/logs?service=api");
  expect(router.state.location.pathname).toBe("/billing/suspended");
  expect(state.load.mock.calls.some(([path]) => path === sharedRouteModules.logs)).toBe(false);
});
it.each([
  "/settings/organization/billing",
  "/billing/suspended",
  "/checkout/success?checkout_id=one",
  "/device?user_code=ABCD",
])("keeps %s available while provisioning and subscription access are blocked", async (href) => {
  state.ready = false;
  state.suspended = true;
  const router = await open(href);
  expect(router.state.location.pathname).toBe(href.split("?")[0]);
});
it("keeps account settings accessible without an organization", async () => {
  state.session = {
    user: { id: "user" },
    session: { activeOrganizationId: null },
  };
  state.member = false;
  expect((await open("/settings/account/profile")).state.location.pathname).toBe(
    "/settings/account/profile",
  );
  expect(state.membershipReads).not.toHaveBeenCalled();
});
it("forces fast automatic creation through setup and resumes data routes after completion", async () => {
  state.createdOrganizationId = "org";
  const router = await open("/logs?service=api#results");
  expect(router.state.location.pathname).toBe("/organization-setup");
  expect(router.state.location.search.returnTo).toBe("/logs?service=api#results");
  state.createdOrganizationId = null;
  // As finishing setup does.
  resetRouteAccess(router.options.context.queryClient);
  await router.navigate({ href: "/logs?service=api#results" });
  expect(router.state.location.pathname).toBe("/logs");
});
it("reuses organization access and policy when only the search changes", async () => {
  const router = await open("/logs?service=api");
  await router.navigate({ href: "/logs?service=web" });
  await router.navigate({ href: "/traces" });
  expect(router.state.location.pathname).toBe("/traces");
  expect(state.membershipReads).toHaveBeenCalledOnce();
  expect(getActiveOrgPolicy).toHaveBeenCalledOnce();
});
it("lets an organization restored elsewhere back in without a reset", async () => {
  state.suspended = true;
  const router = await open("/logs");
  expect(router.state.location.pathname).toBe("/billing/suspended");

  state.suspended = false;
  await router.navigate({ href: "/traces" });
  expect(router.state.location.pathname).toBe("/traces");
});
it("reads organization access again after a reset and preserves the preview destination", async () => {
  const router = await open("/logs");
  state.member = false;
  resetRouteAccess(router.options.context.queryClient);
  const href = "/logs?preview=pr-1&previewOrg=org";
  await router.navigate({ href });
  expect(router.state.location.pathname).toBe("/choose-organization");
  expect(router.state.location.search.returnTo).toBe(href);
});
it("allows invitations before organization selection and after signup", async () => {
  state.session = null;
  const router = await open("/invite/one");
  expect(router.state.location.pathname).toBe("/invite/one");
  state.session = {
    user: { id: "invited" },
    session: { activeOrganizationId: null },
  };
  await router.invalidate();
  expect(router.state.location.pathname).toBe("/invite/one");
});
it("sends a fresh device login to signup with its code preserved", async () => {
  state.session = null;
  const router = await open("/device?user_code=ABCD");
  expect(router.state.location.pathname).toBe("/auth/sign-up");
  expect(router.state.location.search.redirect).toBe("/device?user_code=ABCD");
});
it("opens device approval without an active organization or membership lookup", async () => {
  state.session = {
    user: { id: "user" },
    session: { activeOrganizationId: null },
  };
  state.member = false;
  const router = await open("/device?user_code=ABCD");
  expect(router.state.location.pathname).toBe("/device");
  expect(state.load).toHaveBeenCalledWith(sharedRouteModules.device, undefined);
  expect(state.membershipReads).not.toHaveBeenCalled();
});
it("keeps signed-in creation accessible without an organization", async () => {
  state.session = {
    user: { id: "user" },
    session: { activeOrganizationId: null },
  };
  expect((await open("/create-organization?returnTo=%2Flogs")).state.location.pathname).toBe(
    "/create-organization",
  );
});

it("passes verified organization context to data loaders", async () => {
  await open("/logs");
  expect(state.membershipReads).toHaveBeenCalledOnce();
  expect(state.load).toHaveBeenCalledWith(
    sharedRouteModules.logs,
    expect.objectContaining({ id: "org" }),
  );
});
it("preserves the destination when no organization is selected", async () => {
  state.session = {
    user: { id: "user" },
    session: { activeOrganizationId: null },
  };
  const router = await open("/logs?service=api#results");
  expect(router.state.location.pathname).toBe("/choose-organization");
  expect(router.state.location.search.returnTo).toBe("/logs?service=api#results");
  expect(state.membershipReads).not.toHaveBeenCalled();
});
it("redirects revoked membership before running data loaders", async () => {
  state.member = false;
  const router = await open("/logs?service=api#results");
  expect(router.state.location.pathname).toBe("/choose-organization");
  expect(router.state.location.search.returnTo).toBe("/logs?service=api#results");
  expect(state.load.mock.calls.some(([path]) => path === sharedRouteModules.logs)).toBe(false);
});
it("does not apply another organization's creation continuation", async () => {
  state.createdOrganizationId = "another-org";
  expect((await open("/logs")).state.location.pathname).toBe("/logs");
});
it("keeps organization lookup failures visible instead of redirecting", async () => {
  state.accessError = new Error("Organization database unavailable");
  const router = await open("/logs");
  expect(router.state.location.pathname).toBe("/logs");
  expect(router.state.matches.some((match) => match.error === state.accessError)).toBe(true);
  expect(state.load.mock.calls.some(([path]) => path === sharedRouteModules.logs)).toBe(false);
});
