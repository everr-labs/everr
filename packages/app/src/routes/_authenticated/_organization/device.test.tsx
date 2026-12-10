import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { redirect } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  loaderData: {
    deviceCode: "ABCD1234",
    userName: "CLI",
    orgName: "Org A",
    activeOrganizationId: "org-a",
    organizations: [
      { id: "org-a", name: "Org A" },
      { id: "org-b", name: "Org B" },
    ],
  },
  approveDevice: vi.fn(),
  denyDevice: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  redirect: (await importOriginal<{ redirect: typeof redirect }>()).redirect,
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useLoaderData: () => mocks.loaderData,
  }),
}));
vi.mock("#app/data/auth.ts", () => ({
  getActiveOrganization: vi.fn(),
  getOrganizations: vi.fn(),
}));
vi.mock("#app/data/organization-access.ts", () => ({
  getActiveOrganizationAccess: vi.fn(),
}));
vi.mock("#app/lib/device-auth.ts", () => ({
  approveDevice: mocks.approveDevice,
  denyDevice: mocks.denyDevice,
}));

import { Route as AuthenticatedRoute } from "../../-_authenticated";
import { Route } from "./device";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loaderData.organizations = [
    { id: "org-a", name: "Org A" },
    { id: "org-b", name: "Org B" },
  ];
  mocks.approveDevice.mockResolvedValue({ ok: true });
  mocks.denyDevice.mockResolvedValue({ ok: true });
});

function renderPage() {
  const Component = Route.options.component as React.ComponentType;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Component />
    </QueryClientProvider>,
  );
}

it("returns a legacy Cloud session to its device code after verification, even with no workspace", () => {
  const load = AuthenticatedRoute.options.beforeLoad!;
  const context = {
    requireEmailVerification: true,
    session: {
      user: { emailVerified: false },
      session: { activeOrganizationId: null },
    },
  };
  const href = "/device?user_code=ABCD1234";
  const navigate = (pathname: string, requiresEmailVerification = true) =>
    load({
      context: { ...context, requireEmailVerification: requiresEmailVerification },
      location: { pathname, href: pathname === "/device" ? href : pathname },
    } as Parameters<typeof load>[0]);

  expect(() => navigate("/device")).toThrow(
    expect.objectContaining({
      options: expect.objectContaining({
        to: "/auth/verify-email",
        search: { redirect: href },
        replace: true,
      }),
    }),
  );
  expect(navigate("/device/status")).toEqual({ session: context.session });
  expect(navigate("/device", false)).toEqual({ session: context.session });
});

it("approves the device with the selected organization, retrying after an activation error", async () => {
  mocks.approveDevice.mockResolvedValueOnce({
    ok: false,
    message: "You are no longer a member of this organization.",
  });
  const user = userEvent.setup();
  renderPage();

  const selector = screen.getByRole("combobox", { name: "Organization" });
  expect(selector).toHaveTextContent("Org A");
  await user.click(selector);
  await user.click(await screen.findByRole("option", { name: "Org B" }));
  await user.click(screen.getByRole("button", { name: "Confirm" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "You are no longer a member of this organization.",
  );
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByText("Device approved")).toBeVisible();
  expect(mocks.approveDevice).toHaveBeenLastCalledWith("ABCD1234", "org-b");
});

it("uses the only organization without showing a dropdown", async () => {
  mocks.loaderData.organizations = [{ id: "org-a", name: "Org A" }];
  const user = userEvent.setup();
  renderPage();

  expect(screen.queryByRole("combobox")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Confirm" }));

  expect(mocks.approveDevice).toHaveBeenCalledWith("ABCD1234", "org-a");
});

it("denies the request without activating the selected organization", async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(screen.getByRole("button", { name: "Deny" }));

  expect(mocks.denyDevice).toHaveBeenCalledWith("ABCD1234");
  expect(mocks.approveDevice).not.toHaveBeenCalled();
  expect(await screen.findByText("Request denied")).toBeVisible();
});
