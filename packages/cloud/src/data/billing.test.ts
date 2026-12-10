import { beforeEach, expect, it, vi } from "vite-plus/test";
import { BillingError } from "../billing/types";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  confirm: vi.fn(),
  portal: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createMiddleware: () => ({ middleware: () => ({ server: () => ({}) }) }),
  createServerFn: () => {
    const chain = {
      middleware: () => Object.assign(() => chain, chain),
      validator: () => chain,
      handler:
        (
          fn: (args: {
            data: unknown;
            context: { orgId: string; session: { user: { id: string } } };
          }) => unknown,
        ) =>
        (args?: { data?: unknown }) =>
          fn({
            data: args?.data,
            context: { orgId: "org", session: { user: { id: "owner" } } },
          }),
    };
    return Object.assign(() => chain, chain);
  },
}));
vi.mock("@everr/app/env", () => ({
  env: { BETTER_AUTH_URL: "https://app.example", POLAR_PRO_PRODUCT_ID: "pro" },
}));
vi.mock("@everr/app/db/client", () => ({ db: {} }));
vi.mock("@everr/app/lib/serverFn", async () => {
  const { createServerFn } = await import("@tanstack/react-start");
  return {
    requireOrgAllowingSuspendedMiddleware: {},
    createOrganizationAdminAllowingSuspendedServerFn: createServerFn(),
  };
});
vi.mock("@everr/app/identity/server", () => ({ auth: { api: {} } }));
vi.mock("../billing-data.server", () => ({}));
vi.mock("../billing/server", () => ({
  billing: {
    startUpgradeCheckout: mocks.start,
    confirmUpgradeCheckout: mocks.confirm,
    openPortal: mocks.portal,
  },
}));

import { confirmOrgCheckout, getOrgPortalUrl, startOrgCheckout } from "./billing";

beforeEach(() => vi.resetAllMocks());
it("passes the authenticated org and user to upgrade", async () => {
  await startOrgCheckout({ data: { slug: "pro" } });
  expect(mocks.start).toHaveBeenCalledWith("org", "owner");
});
it("returns an unverified buyer to billing after verifying their address", async () => {
  mocks.start.mockRejectedValueOnce(new BillingError("email_not_verified", "Verify your email."));
  const { url } = await startOrgCheckout({ data: { slug: "pro" } });
  const next = new URL(url, "https://app.example");
  expect(next.pathname).toBe("/auth/verify-email");
  expect(next.searchParams.get("redirect")).toBe("/settings/organization/billing");
});
it("scopes confirmation to the authenticated org and user", async () => {
  await confirmOrgCheckout({ data: { checkoutId: "checkout" } });
  expect(mocks.confirm).toHaveBeenCalledWith("org", "owner", "checkout");
});
it("scopes portal access to the authenticated org and user", async () => {
  await getOrgPortalUrl();
  expect(mocks.portal).toHaveBeenCalledWith("org", "owner");
});

vi.mock("../app/env", async () => ({
  appEnv: (await import("@everr/app/env")).env,
}));
