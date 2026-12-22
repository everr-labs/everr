import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { type HomeStatus, HomeSearchSchema } from "#app/common/onboarding.ts";
import { AccountSettings } from "#app/components/account-settings/account-settings.tsx";
import { DeleteAccountDialog } from "#app/components/account-settings/delete-account-dialog.tsx";
import { homeStatusQueryOptions } from "#app/data/onboarding/options.ts";
import { ConsentGate } from "#app/telemetry/consent-gate.tsx";

const settings = vi.hoisted(() => ({ name: "Acme", memberRole: "owner", inSetup: false }));

vi.mock("#app/data/organization-access.ts", () => ({
  getActiveOrganizationAccess: async () => ({
    status: "available",
    organization: { id: "test_org", name: settings.name, metadata: null },
    memberRole: settings.memberRole,
    entryRedirect: settings.inSetup ? { to: "/setup" } : undefined,
  }),
}));

vi.mock("#app/data/product.ts", () => ({
  getActiveOrgPolicy: async () => ({ access: "enabled" }),
}));

vi.mock("#app/data/organization-settings.ts", () => ({
  renameOrganization: async ({ data }: { data: { name: string } }) => {
    settings.name = data.name;
    return { name: settings.name };
  },
}));

vi.mock("#app/integrations/github/page.tsx", () => ({
  GithubPage: () => <h1>GitHub</h1>,
  githubInstallStatusOptions: { queryKey: ["github-install-status"], queryFn: async () => [] },
}));

vi.mock("#app/lib/auth-client.ts", () => ({
  authClient: {
    useActiveOrganization: () => ({ data: null }),
    useSession: () => ({ data: null }),
    $store: { notify: vi.fn() },
  },
}));

vi.mock("#app/data/onboarding/server.ts", () => ({
  getHomeStatus: vi.fn(() => new Promise(() => {})),
  completeOnboarding: vi.fn(),
}));

vi.mock("@composition/layouts", () => ({
  layouts: { UserMenu: () => <div>User menu</div> },
}));

vi.mock("#app/components/command-bar.tsx", () => ({
  CommandBar: () => <div>Command bar</div>,
}));

vi.mock("#app/components/preview-indicator.tsx", () => ({
  PreviewIndicator: () => <div>Preview indicator</div>,
}));

import { Route as OrganizationDashboardRoute } from "./-_dashboard";
import { Route as OrganizationRoute } from "../-_organization";
import { Route as SettingsRoute } from "../-settings";
import { Route as SettingsIndexRoute } from "../settings/index";
import { Route as OrganizationSettingsRoute } from "../settings/-organization";
import { Route as OrganizationSettingsIndexRoute } from "../settings/organization/index";
import { Route as SettingsAccessRoute } from "../settings/organization/_appAccess";
import { Route as GeneralRoute } from "../settings/organization/_appAccess/general";
import { Route as IntegrationsRoute } from "../settings/organization/_appAccess/integrations";

const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

function renderLayout({
  path = "/",
  status,
  activeOrganizationId = "test_org",
  memberRole = "owner",
  githubEnabled = false,
  inSetup = false,
}: {
  path?: string;
  status?: HomeStatus;
  activeOrganizationId?: string;
  memberRole?: string;
  githubEnabled?: boolean;
  inSetup?: boolean;
} = {}) {
  settings.name = "Acme";
  settings.memberRole = memberRole;
  settings.inSetup = inSetup;
  const client = new QueryClient();
  clients.push(client);
  const rootRoute = createRootRoute({
    beforeLoad: () => ({ queryClient: client, githubEnabled }),
  });
  const authenticatedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "_authenticated",
    beforeLoad: () => ({
      session: { user: { id: "test_user" }, session: { id: "test_session", activeOrganizationId } },
    }),
  });
  const organizationRoute = createRoute({
    ...(activeOrganizationId ? (OrganizationRoute.options as object) : {}),
    getParentRoute: () => authenticatedRoute,
    id: "_organization",
  });
  const dashboardRoute = createRoute({
    ...(OrganizationDashboardRoute.options as object),
    getParentRoute: () => organizationRoute,
    id: "_dashboard",
  });
  const appAccessRoute = createRoute({ getParentRoute: () => dashboardRoute, id: "_appAccess" });
  const provisionedRoute = createRoute({
    getParentRoute: () => appAccessRoute,
    id: "_provisioned",
    staticData: { showDataControls: true },
  });
  const paddedRoute = createRoute({ getParentRoute: () => provisionedRoute, id: "_padded" });
  const homeRoute = createRoute({
    getParentRoute: () => paddedRoute,
    path: "/",
    validateSearch: HomeSearchSchema,
    component: () => <div>Route content</div>,
  });
  const settingsRoute = createRoute({
    ...(SettingsRoute.options as object),
    getParentRoute: () => authenticatedRoute,
    path: "settings",
  });
  const settingsIndex = createRoute({
    ...(SettingsIndexRoute.options as object),
    getParentRoute: () => settingsRoute,
    path: "/",
  });
  const profileRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "account/profile",
    staticData: { breadcrumb: "Profile" },
    component: () => (
      <AccountSettings>
        <DeleteAccountDialog onDelete={async () => {}} />
      </AccountSettings>
    ),
  });
  const organizationSettingsRoute = createRoute({
    ...(OrganizationSettingsRoute.options as object),
    getParentRoute: () => settingsRoute,
    path: "organization",
  });
  const organizationSettingsIndex = createRoute({
    ...(OrganizationSettingsIndexRoute.options as object),
    getParentRoute: () => organizationSettingsRoute,
    path: "/",
  });
  const settingsAccess = createRoute({
    ...(SettingsAccessRoute.options as object),
    getParentRoute: () => organizationSettingsRoute,
    id: "_appAccess",
  });
  const generalRoute = createRoute({
    ...(GeneralRoute.options as object),
    getParentRoute: () => settingsAccess,
    path: "general",
  });
  const integrationsRoute = createRoute({
    ...(IntegrationsRoute.options as object),
    getParentRoute: () => settingsAccess,
    path: "integrations",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authenticatedRoute.addChildren([
        organizationRoute.addChildren([
          dashboardRoute.addChildren([
            appAccessRoute.addChildren([
              provisionedRoute.addChildren([paddedRoute.addChildren([homeRoute])]),
            ]),
          ]),
        ]),
        settingsRoute.addChildren([
          settingsIndex,
          profileRoute,
          organizationSettingsRoute.addChildren([
            organizationSettingsIndex,
            settingsAccess.addChildren([generalRoute, integrationsRoute]),
          ]),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  if (status) client.setQueryData(homeStatusQueryOptions("test_user", "test_org").queryKey, status);
  const view = render(
    <QueryClientProvider client={client}>
      <ConsentGate initialConsent="denied">
        <RouterProvider router={router} />
      </ConsentGate>
    </QueryClientProvider>,
  );
  return { router, ...view };
}

const timeRangePicker = () => screen.queryByRole("button", { name: /last 7 days/i });
const refreshPicker = (container: HTMLElement) =>
  container.querySelector("[data-app-header] .lucide-refresh-cw");

describe("dashboard layout", () => {
  it("can return home without the mismatched preview", async () => {
    const { router } = renderLayout({ path: "/?preview=pr-1&previewOrg=other_org" });

    expect(await screen.findByText("This preview belongs to another organization")).toBeVisible();
    expect(screen.getByText("other_org")).toBeVisible();
    expect(screen.queryByText("Route content")).toBeNull();
    await userEvent.click(screen.getByRole("link", { name: "Back to app" }));
    expect(await screen.findByText("Route content")).toBeVisible();
    expect(router.state.location.search).not.toHaveProperty("preview");
    expect(router.state.location.search).not.toHaveProperty("previewOrg");
  });

  it("renders only route content when there is no active organization", async () => {
    renderLayout({ activeOrganizationId: "" });

    expect(await screen.findByText("Route content")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Dashboards" })).toBeNull();
    expect(screen.queryByRole("banner")).toBeNull();
  });

  it("renders organization navigation when there is an active organization", async () => {
    renderLayout();

    expect(await screen.findByText("Route content")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboards" })).toBeInTheDocument();
    expect(screen.getByText("User menu")).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });

  it.each([
    { role: "owner", landing: "/settings/organization/general" },
    { role: "admin", landing: "/settings/organization/general" },
    { role: "member", landing: "/settings/account/profile" },
  ])("opens Settings on the page a $role may use", async ({ role, landing }) => {
    const { router } = renderLayout({ memberRole: role });

    await userEvent.click(await screen.findByRole("link", { name: "Settings" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(landing));
  });

  it("refuses the Organization pages to a member", async () => {
    renderLayout({ path: "/settings/organization/general", memberRole: "member" });

    expect(await screen.findByText("Not authorized")).toBeVisible();
    expect(screen.queryByLabelText("Organization name")).toBeNull();
  });

  it.each(["owner", "admin"])("lets an %s rename the Organization from Settings", async (role) => {
    const { router } = renderLayout({ memberRole: role });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "General" })).toBeVisible();
    expect(screen.getByRole("link", { name: /everr.*observability made simple/i })).toBeVisible();
    expect(screen.getByText("User menu")).toBeVisible();
    expect(router.state.location.pathname).toBe("/settings/organization/general");
    expect(screen.queryByRole("link", { name: "Billing" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Third-party integrations" })).toBeNull();
    expect(screen.getByRole("link", { name: "Members" })).toBeVisible();

    const name = screen.getByLabelText("Organization name");
    await user.clear(name);
    await user.type(name, "Renamed Organization");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Organization name saved.")).toBeVisible();
    expect(screen.getByLabelText("Organization name")).toHaveValue("Renamed Organization");

    await user.click(screen.getByRole("link", { name: "Back to app" }));
    expect(await screen.findByText("Route content")).toBeVisible();
    expect(router.state.location.pathname).toBe("/");
    await user.click(screen.getByRole("link", { name: "Settings" }));
    expect(await screen.findByLabelText("Organization name")).toHaveValue("Renamed Organization");
  });

  it("opens GitHub settings from the sidebar where the integration is enabled", async () => {
    renderLayout({ path: "/settings/organization/general", githubEnabled: true });

    await userEvent.click(await screen.findByRole("link", { name: "Third-party integrations" }));
    expect(await screen.findByRole("heading", { name: "GitHub" })).toBeVisible();
  });

  it("rejects a direct GitHub settings link where the integration is disabled", async () => {
    renderLayout({ path: "/settings/organization/integrations" });

    expect(await screen.findByText("Not Found")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "GitHub" })).toBeNull();
  });

  it.each(["onboarding", "dashboard", "reopened"])(
    "keeps navigation and shows time controls only for the ordinary Home (%s)",
    async (view) => {
      const status: HomeStatus = {
        appUrl: "https://app.example.test",
        canCreateKeys: false,
        onboardingCompleted: ["dashboard", "reopened"].includes(view),
      };
      const { container } = renderLayout({ path: view === "reopened" ? "/?setup=1" : "/", status });

      expect(await screen.findByText("Route content")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Dashboards" })).toBeInTheDocument();
      expect(screen.getByText("Command bar")).toBeInTheDocument();
      expect(Boolean(timeRangePicker())).toBe(view === "dashboard");
      expect(Boolean(refreshPicker(container))).toBe(view === "dashboard");
    },
  );

  it.each([
    { label: "Home", path: "/", shown: true },
    { label: "a reopened setup", path: "/?setup=1", shown: false },
  ])("time controls while $label loads its status: shown=$shown", async ({ path, shown }) => {
    renderLayout({ path });

    expect(await screen.findByText("Route content")).toBeInTheDocument();
    expect(Boolean(timeRangePicker())).toBe(shown);
  });

  it("applies privacy preferences inline on Profile without an organization", async () => {
    const { router } = renderLayout({
      path: "/settings/account/profile",
      activeOrganizationId: "",
    });
    const user = userEvent.setup();

    const privacy = await screen.findByText("Privacy preferences");
    const dangerZone = screen.getByText("Danger Zone");
    expect(
      Boolean(privacy.compareDocumentPosition(dangerZone) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(screen.getByRole("switch", { name: "Essential (always on)" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const analytics = screen.getByRole("switch", { name: "Analytics" });
    expect(analytics).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Deny" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept all" })).not.toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();

    await user.click(analytics);
    expect(analytics).toBeChecked();

    await user.click(analytics);
    expect(analytics).not.toBeChecked();
    expect(router.state.location.pathname).toBe("/settings/account/profile");
  });

  it("opens only the Account pages from Settings for a member", async () => {
    const { router } = renderLayout({ memberRole: "member" });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Profile" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/settings/account/profile");
    const sidebar = within(screen.getByRole("navigation", { name: "Settings" }));
    expect(sidebar.getByRole("link", { name: "Profile" })).toBeVisible();
    expect(sidebar.getByRole("link", { name: "Security" })).toBeVisible();
    expect(sidebar.queryByRole("link", { name: "General" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "breadcrumb" })).toHaveTextContent("Profile");
    expect(timeRangePicker()).toBeNull();
  });

  it.each(["/settings", "/settings/organization"])(
    "defaults %s to Profile during setup when Billing is unavailable",
    async (path) => {
      const { router } = renderLayout({ path, inSetup: true });

      expect(await screen.findByRole("heading", { name: "Profile" })).toBeVisible();
      expect(router.state.location.pathname).toBe("/settings/account/profile");
      const sidebar = within(screen.getByRole("navigation", { name: "Settings" }));
      expect(sidebar.queryByRole("link", { name: "General" })).toBeNull();
      expect(sidebar.queryByRole("link", { name: "Billing" })).toBeNull();
    },
  );

  it("keeps the Organization pages beside Account for an admin", async () => {
    const { router } = renderLayout({ path: "/settings/organization/general" });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("link", { name: "Profile" }));
    expect(await screen.findByRole("heading", { name: "Profile" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/settings/account/profile");
    await user.click(screen.getByRole("link", { name: "General" }));
    expect(await screen.findByRole("heading", { name: "General" })).toBeVisible();
  });
});

describe("dashboard time range", () => {
  it("swaps two dates given in the wrong order", async () => {
    const { router } = renderLayout({
      path: "/?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z",
    });

    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        from: "2026-01-01T00:00:00Z",
        to: "2026-01-02T00:00:00Z",
      }),
    );
  });

  it("keeps a relative range that ends before it starts", async () => {
    const { router } = renderLayout({ path: "/?from=now&to=now-1h" });

    expect(await screen.findByText("Route content")).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ from: "now", to: "now-1h" });
  });
});
