import type * as ReactRouterTypes from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  router: { navigate: vi.fn(), invalidate: vi.fn() },
  entitlement: vi.fn(),
  portal: vi.fn(),
  checkout: vi.fn(),
  settings: vi.fn(),
  transfer: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof ReactRouterTypes>()),
  useRouter: () => mocks.router,
  Link: ({ children }: { children: ReactNode }) => <a href="/account">{children}</a>,
}));
vi.mock("../data/organizations", () => ({
  createOrganization: mocks.create,
}));
vi.mock("../data/billing", () => ({
  getOrgBillingSettings: mocks.settings,
  changeOrgBillingOwner: mocks.transfer,
  getOrgEntitlement: mocks.entitlement,
  getOrgPortalUrl: mocks.portal,
  startOrgCheckout: mocks.checkout,
}));
vi.mock("@everr/app/identity/client", () => ({
  authClient: {
    useActiveOrganization: () => ({ data: { id: "org", name: "Acme" } }),
    organization: { setActive: vi.fn() },
  },
}));
vi.mock("@everr/ui/components/page-layout", () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

import { OrganizationCreation } from "../components/organization-creation";
import { Route } from "../routes/_authenticated/_organization/settings/billing";

const BillingPage = Route.options.component as ComponentType;
function billingPage() {
  vi.spyOn(Route, "useRouteContext").mockReturnValue({
    organization: { id: "org", name: "Acme" },
  } as ReturnType<typeof Route.useRouteContext>);
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <BillingPage />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.settings.mockResolvedValue({
    owner: { id: "owner", name: "Owner", email: "owner@example.com" },
    candidates: [],
    canChangeOwner: false,
  });
});
it("submits a new Pro organization with its plan, name and default destination", async () => {
  mocks.create.mockRejectedValue(new Error("Test checkout failure"));
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <OrganizationCreation canCreateHobby={false} />
    </QueryClientProvider>,
  );
  expect(screen.queryByLabelText(/billing email/i)).not.toBeInTheDocument();
  await userEvent.type(screen.getByLabelText("Organization name"), "Acme");
  await userEvent.click(screen.getByRole("button", { name: "Continue to checkout" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Test checkout failure");
  expect(mocks.create).toHaveBeenCalledWith({
    data: { plan: "pro", organizationName: "Acme", returnTo: "/" },
  });
});
it("shows upgrade immediately for a Hobby organization", async () => {
  mocks.entitlement.mockResolvedValue({ plan: "hobby", appState: "hobby" });
  mocks.checkout.mockRejectedValue(new Error("Checkout unavailable"));
  billingPage();
  const upgrade = await screen.findByRole("button", { name: "Upgrade to Pro" });
  expect(screen.queryByLabelText(/billing email/i)).not.toBeInTheDocument();
  await userEvent.click(upgrade);
  expect(await screen.findByRole("alert")).toHaveTextContent("Checkout unavailable");
  expect(upgrade).toBeEnabled();
  expect(mocks.checkout).toHaveBeenCalledWith({ data: { slug: "pro" } });
});
it("keeps the portal retryable when the customer is missing", async () => {
  mocks.entitlement.mockResolvedValue({ plan: "pro", appState: "pro" });
  mocks.portal.mockRejectedValue(
    new Error("Billing is currently unavailable. Please try again or contact support."),
  );
  billingPage();
  const portal = await screen.findByRole("button", {
    name: "Open billing portal",
  });
  await userEvent.click(portal);
  expect(await screen.findByRole("alert")).toHaveTextContent("Billing is currently unavailable");
  expect(portal).toBeEnabled();
  expect(screen.queryByLabelText(/billing email/i)).not.toBeInTheDocument();
});

it("allows an owner to select a different billing owner", async () => {
  mocks.entitlement.mockResolvedValue({ plan: "pro", appState: "pro" });
  const people = [
    { id: "owner", name: "Owner", email: "owner@example.com" },
    { id: "other", name: "Other", email: "other@example.com" },
  ];
  mocks.settings.mockResolvedValue({
    owner: people[0],
    candidates: people,
    canChangeOwner: true,
  });
  mocks.transfer.mockResolvedValue({ status: "completed" });
  billingPage();
  await userEvent.selectOptions(await screen.findByLabelText("Billing owner"), "other");
  await userEvent.click(screen.getByRole("button", { name: "Save billing owner" }));
  expect(mocks.transfer).toHaveBeenCalledWith({ data: { userId: "other" } });
});

vi.mock("../organization-provisioning/actions", () => ({
  completeOrganizationSetup: vi.fn().mockResolvedValue(undefined),
  getOrganizationProvisioningStatus: vi.fn().mockResolvedValue(null),
  retryOrganizationProvisioning: vi.fn(),
}));
