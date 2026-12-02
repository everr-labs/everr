import { getActiveOrganizationAccess } from "@everr/app/data/organization-access";
import { organizationAccessKey, routeAccessQuery } from "@everr/app/lib/route-access-cache";
import { ConsentGate } from "@everr/app/telemetry/consent-gate";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { productRouteFiles, sharedRouteModules } from "@everr/app/testing/routes";
import {
  createFileRoute,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

const billing = vi.hoisted(() => ({
  getSuspendedOrgRecovery: vi.fn(),
  getOrgEntitlement: vi.fn(),
}));
const organization = vi.hoisted(() => ({
  activeId: "org-1",
  memberRole: "owner",
  name: "Acme",
  githubEnabled: true,
  ready: true,
  suspended: false,
  inSetup: false,
}));

vi.mock("@everr/app/identity/client", () => ({
  authClient: {
    organization: {
      setActive: async ({ organizationId }: { organizationId: string }) => {
        organization.activeId = organizationId;
        return { error: null };
      },
    },
    useSession: () => ({ data: { user: { id: "user-1", name: "Test User" } } }),
    useActiveOrganization: () => ({ data: { id: organization.activeId, name: organization.name } }),
    useListOrganizations: () => ({
      data: [
        { id: "org-1", name: organization.name },
        { id: "org-2", name: "Other Organization" },
      ],
    }),
  },
}));

vi.mock("../data/billing", () => ({
  ...billing,
  getOrgPortalUrl: vi.fn(),
  getOrgBillingSettings: vi.fn().mockResolvedValue(null),
  startOrgCheckout: vi.fn(),
  downgradeSuspendedOrganization: vi.fn(),
}));
vi.mock("@everr/app/data/product", () => ({
  getActiveOrgPolicy: async () => ({ access: organization.suspended ? "suspended" : "enabled" }),
}));
vi.mock("@everr/app/data/organization-access", () => ({
  getActiveOrganizationAccess: vi.fn(async () => ({
    status: "available",
    organization: {
      id: organization.activeId,
      name: organization.name,
      metadata: { clickhouseReady: organization.ready },
    },
    memberRole: organization.activeId === "org-1" ? organization.memberRole : "member",
    entryRedirect: organization.inSetup ? { to: "/organization-setup" } : undefined,
  })),
}));

const testedRoutes = [
  "/_authenticated/-settings.tsx",
  "/_authenticated/settings/index.tsx",
  "/_authenticated/settings/-organization.tsx",
  "/_authenticated/settings/organization/index.tsx",
  "/_authenticated/settings/organization/_appAccess.tsx",
  "/_organization/_dashboard/_padded/billing.tsx",
  "/_organization/_dashboard/_padded/billing_.suspended.tsx",
  "/_authenticated/settings/organization/billing.tsx",
  "/_organization/api-keys.tsx",
  "/_organization/github.tsx",
  "/_organization/users-management.tsx",
];

// Exercise the real redirects, route guards and settings layout in the Cloud tree.

for (const path of [
  ...productRouteFiles,
  ...Object.keys(import.meta.glob("../routes/**/*.{ts,tsx}")).map(
    (path) => new URL(path, import.meta.url).pathname,
  ),
]) {
  if (
    path === sharedRouteModules.organization ||
    testedRoutes.some((suffix) => path.endsWith(suffix))
  )
    continue;
  vi.doMock(path, () => ({
    Route:
      path === sharedRouteModules.root
        ? createRootRoute({
            beforeLoad: () => ({
              githubEnabled: organization.githubEnabled,
              session: {
                user: { id: "user-1" },
                session: { id: "session-1", activeOrganizationId: organization.activeId },
              },
            }),
          })
        : createFileRoute()({}),
  }));
}

const { routeTree } = await import("@composition/routes");

beforeEach(() => {
  organization.activeId = "org-1";
  organization.memberRole = "owner";
  organization.githubEnabled = true;
  organization.ready = true;
  organization.suspended = false;
  organization.inSetup = false;
  billing.getOrgEntitlement.mockImplementation(async () => ({
    plan: "pro",
    appState: organization.suspended ? "suspended" : "pro",
    status: "active",
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function visit(
  path: string,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const router = createRouter({
    routeTree,
    context: { queryClient, explore: fakeExploreBackend() },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <ConsentGate initialConsent="denied">
        <RouterProvider router={router} />
      </ConsentGate>
    </QueryClientProvider>,
  );
  return router;
}

test.each(["owner", "admin", "member"])(
  "a suspended %s can see recovery without entering the billing admin route",
  async (role) => {
    organization.memberRole = role;
    billing.getSuspendedOrgRecovery.mockResolvedValue({
      entitlement: { appState: "suspended" },
      canManageBilling: role !== "member",
      canDowngrade: role === "owner",
      ownsAnotherHobby: false,
    });

    await visit("/billing/suspended");

    expect(await screen.findByText("Pro subscription suspended")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage billing" }) !== null).toBe(
      role !== "member",
    );
    expect(screen.queryByRole("link", { name: "Billing settings" })?.getAttribute("href")).toBe(
      role === "member" ? undefined : "/settings/organization/billing",
    );
    expect(screen.queryByRole("button", { name: "Downgrade to Hobby" }) !== null).toBe(
      role === "owner",
    );
    expect(
      screen.queryByText("Contact an organization Owner or Admin to restore billing.") !== null,
    ).toBe(role === "member");
  },
);

test.each([
  ["/billing", "/settings/organization/billing"],
  ["/api-keys", "/settings/organization/api-keys"],
  ["/github", "/settings/organization/integrations"],
  ["/users-management", "/settings/organization/members"],
])("redirects %s and enforces authorization on %s", async (path, destination) => {
  organization.memberRole = "member";
  const router = await visit(path);
  expect(await screen.findByRole("heading", { name: "Not authorized" })).toBeVisible();
  expect(router.state.location.pathname).toBe(destination);
  expect(billing.getOrgEntitlement).not.toHaveBeenCalled();
  expect(billing.getSuspendedOrgRecovery).not.toHaveBeenCalled();
});

test("opens General by default and links back to the active Organization home", async () => {
  const router = await visit("/settings");

  expect(router.state.location.pathname).toBe("/settings/organization/general");
  expect(await screen.findByText("Acme")).toBeVisible();
  expect(screen.getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Billing" })).toHaveAttribute(
    "href",
    "/settings/organization/billing",
  );
  expect(screen.getByRole("link", { name: "Members" })).toBeVisible();
  expect(screen.getByRole("link", { name: "API keys" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Third-party integrations" })).toBeVisible();

  await userEvent.click(screen.getByRole("link", { name: "Back to app" }));
  expect(router.state.location.pathname).toBe("/");
});

test.each(["/settings", "/settings/account/profile", "/settings/account/security"])(
  "opens the selected Organization's home when switching from %s",
  async (path) => {
    const router = await visit(path);
    const user = userEvent.setup();

    expect(
      await screen.findByRole("link", { name: /everr.*observability made simple/i }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Test User/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Other Organization" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(organization.activeId).toBe("org-2");
  },
);

test.each(["suspended", "provisioning"])("keeps Billing available while %s", async (state) => {
  organization.suspended = state === "suspended";
  organization.ready = state !== "provisioning";
  billing.getSuspendedOrgRecovery.mockResolvedValue({
    entitlement: { appState: "suspended" },
    canManageBilling: true,
  });
  const router = await visit("/settings");

  expect(router.state.location.pathname).toBe("/settings/organization/billing");
  expect(await screen.findByRole("heading", { name: "Billing" })).toBeVisible();
  const sidebar = within(screen.getByRole("navigation", { name: "Settings" }));
  expect(sidebar.getByRole("link", { name: "Back to app" })).toBeVisible();
  expect(sidebar.getByRole("link", { name: "Billing" })).toHaveAttribute("aria-current", "page");
  for (const name of ["General", "Members", "API keys", "Third-party integrations"]) {
    expect(sidebar.queryByRole("link", { name })).toBeNull();
  }

  await act(() => router.navigate({ to: "/settings/organization/general" }));
  expect(router.state.location.pathname).toBe(
    state === "suspended" ? "/billing/suspended" : "/organization-pending",
  );
});

test("preserves the GitHub callback outcome when following a legacy URL", async () => {
  const router = await visit("/github?github_install=error&reason=already_linked");

  expect(router.state.location.pathname).toBe("/settings/organization/integrations");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Failed to link GitHub installation (already_linked).",
  );
});

test.each([
  ["/billing", false],
  ["/settings/organization/billing", true],
  ["/settings", true],
  ["/settings/organization", false],
])("keeps %s usable during Organization setup with storage ready=%s", async (path, ready) => {
  organization.ready = ready;
  organization.inSetup = true;
  const router = await visit(path);

  expect(router.state.location.pathname).toBe("/settings/organization/billing");
  expect(await screen.findByRole("heading", { name: "Billing" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "General" })).toBeNull();

  await userEvent.click(screen.getByRole("link", { name: "Back to app" }));
  expect(router.state.location.pathname).toBe("/organization-setup");
});

test("keeps Security accessible when reading organization access fails", async () => {
  vi.mocked(getActiveOrganizationAccess).mockRejectedValueOnce(new Error("Service unavailable"));
  const router = await visit("/settings/account/security");

  const sidebar = within(await screen.findByRole("navigation", { name: "Settings" }));
  expect(router.state.location.pathname).toBe("/settings/account/security");
  expect(sidebar.getByRole("link", { name: "Security" })).toHaveAttribute("aria-current", "page");
  expect(sidebar.queryByRole("link", { name: "Billing" })).toBeNull();
});

test.each([
  ["member", "admin", "/settings/organization/general"],
  ["admin", "member", "/settings/account/profile"],
])("refreshes a cached %s role after it changes to %s", async (cached, current, destination) => {
  const queryClient = new QueryClient();
  organization.memberRole = cached;
  await queryClient.ensureQueryData(
    routeAccessQuery(
      organizationAccessKey({ session: { id: "session-1", activeOrganizationId: "org-1" } }),
      () => getActiveOrganizationAccess(),
    ),
  );
  organization.memberRole = current;
  const router = await visit("/settings", queryClient);

  expect(router.state.location.pathname).toBe(destination);
  const sidebar = within(await screen.findByRole("navigation", { name: "Settings" }));
  expect(Boolean(sidebar.queryByRole("link", { name: "General" }))).toBe(current === "admin");
});

test.each(["/settings/account/profile", "/settings/account/security"])(
  "keeps %s open to a member of a suspended organization",
  async (href) => {
    organization.suspended = true;
    organization.memberRole = "member";
    const router = await visit(href);

    const sidebar = within(await screen.findByRole("navigation", { name: "Settings" }));
    expect(router.state.location.pathname).toBe(href);
    expect(sidebar.getByRole("link", { name: "Profile" })).toBeVisible();
    expect(sidebar.getByRole("link", { name: "Security" })).toBeVisible();
    expect(sidebar.queryByRole("link", { name: "Billing" })).toBeNull();
  },
);

test("offers only Billing from the Account pages of a suspended organization", async () => {
  organization.suspended = true;
  await visit("/settings/account/profile");

  const sidebar = within(await screen.findByRole("navigation", { name: "Settings" }));
  expect(await sidebar.findByRole("link", { name: "Billing" })).toBeVisible();
  expect(sidebar.getByRole("link", { name: "Profile" })).toBeVisible();
  expect(sidebar.queryByRole("link", { name: "General" })).toBeNull();
});

test("restores Settings sections when Billing refreshes a recovered subscription", async () => {
  organization.suspended = true;
  const router = await visit("/settings/organization/billing");
  expect(await screen.findByRole("heading", { name: "Billing" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "General" })).toBeNull();

  organization.suspended = false;
  await act(() => router.options.context.queryClient.invalidateQueries());

  expect(await screen.findByRole("link", { name: "General" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/settings/organization/billing");
});

test("opens General when a cached suspension has cleared", async () => {
  organization.suspended = true;
  const router = await visit("/settings/account/profile");
  expect(screen.queryByRole("link", { name: "General" })).toBeNull();

  organization.suspended = false;
  await act(() => router.navigate({ to: "/settings" }));

  expect(router.state.location.pathname).toBe("/settings/organization/general");
  const sidebar = within(await screen.findByRole("navigation", { name: "Settings" }));
  for (const name of ["General", "Members", "API keys"]) {
    expect(sidebar.getByRole("link", { name })).toBeVisible();
  }
});

test.each(["hobby", "pro"])("%s organizations leave recovery", async (appState) => {
  billing.getSuspendedOrgRecovery.mockResolvedValue({
    entitlement: { appState },
  });
  const router = await visit("/billing/suspended");
  expect(router.state.location.pathname).toBe("/");
  expect(screen.queryByText("Pro subscription suspended")).not.toBeInTheDocument();
});

import { fakeExploreBackend } from "@everr/telemetry-explorer/testing";
