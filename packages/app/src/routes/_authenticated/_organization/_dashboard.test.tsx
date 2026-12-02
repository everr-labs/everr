import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { type HomeStatus, HomeSearchSchema } from "#app/common/onboarding.ts";
import { homeStatusQueryOptions } from "#app/data/onboarding/options.ts";

const settings = vi.hoisted(() => ({ name: "Acme", memberRole: "owner" }));

vi.mock("#app/data/organization-access.ts", () => ({
  getActiveOrganizationAccess: async () => ({
    status: "available",
    organization: { id: "test_org", name: settings.name, metadata: null },
    memberRole: settings.memberRole,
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

import { Route as AccountDashboardRoute } from "../-_dashboard";
import { Route as OrganizationDashboardRoute } from "./-_dashboard";
import { Route as OrganizationRoute } from "../-_organization";
import { Route as SettingsRoute } from "./-_settings";
import { Route as SettingsAccessRoute } from "./settings/_appAccess";
import { Route as GeneralRoute } from "./settings/_appAccess/general";
import { Route as IntegrationsRoute } from "./settings/_appAccess/integrations";
import { Route as SettingsIndexRoute } from "./settings/index";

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
}: {
  path?: string;
  status?: HomeStatus;
  activeOrganizationId?: string;
  memberRole?: string;
  githubEnabled?: boolean;
} = {}) {
  settings.name = "Acme";
  settings.memberRole = memberRole;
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
  const accountDashboardRoute = createRoute({
    ...(AccountDashboardRoute.options as object),
    getParentRoute: () => authenticatedRoute,
    id: "_dashboard",
  });
  const accountRoute = createRoute({
    getParentRoute: () => accountDashboardRoute,
    path: "/account",
    staticData: { breadcrumb: "Account" },
    component: () => <div>Account content</div>,
  });
  const settingsRoute = createRoute({
    ...(SettingsRoute.options as object),
    getParentRoute: () => organizationRoute,
    path: "settings",
  });
  const settingsIndex = createRoute({
    ...(SettingsIndexRoute.options as object),
    getParentRoute: () => settingsRoute,
    path: "/",
  });
  const settingsAccess = createRoute({
    ...(SettingsAccessRoute.options as object),
    getParentRoute: () => settingsRoute,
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
            settingsRoute.addChildren([
              settingsIndex,
              settingsAccess.addChildren([generalRoute, integrationsRoute]),
            ]),
          ]),
        ]),
        accountDashboardRoute.addChildren([accountRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  if (status) client.setQueryData(homeStatusQueryOptions("test_user", "test_org").queryKey, status);
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, ...view };
}

const timeRangePicker = () => screen.queryByRole("button", { name: /last 7 days/i });
const refreshPicker = (container: HTMLElement) =>
  container.querySelector("[data-app-header] .lucide-refresh-cw");

describe("dashboard layout", () => {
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

  it.each(["owner", "admin", "member"])(
    "shows the Settings link to a %s when authorized",
    async (role) => {
      renderLayout({ memberRole: role });

      expect(await screen.findByText("Route content")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Settings" })?.getAttribute("href")).toBe(
        role === "member" ? undefined : "/settings",
      );
    },
  );

  it.each(["owner", "admin"])("lets an %s rename the Organization from Settings", async (role) => {
    const { router } = renderLayout({ memberRole: role });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "General" })).toBeVisible();
    expect(screen.getByRole("link", { name: /everr.*observability made simple/i })).toBeVisible();
    expect(screen.getByText("User menu")).toBeVisible();
    expect(router.state.location.pathname).toBe("/settings/general");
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
    renderLayout({ path: "/settings/general", githubEnabled: true });

    await userEvent.click(await screen.findByRole("link", { name: "Third-party integrations" }));
    expect(await screen.findByRole("heading", { name: "GitHub" })).toBeVisible();
  });

  it("rejects a direct GitHub settings link where the integration is disabled", async () => {
    renderLayout({ path: "/settings/integrations" });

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

  it("frames the account pages without the organization's time range", async () => {
    const { container } = renderLayout({ path: "/account" });

    expect(await screen.findByText("Account content")).toBeInTheDocument();
    expect(screen.getByRole("banner")).toHaveTextContent("Account");
    expect(screen.queryByText("Command bar")).toBeNull();
    expect(timeRangePicker()).toBeNull();
    expect(refreshPicker(container)).toBeNull();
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
