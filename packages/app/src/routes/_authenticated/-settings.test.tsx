import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { expectedOrganizationHeaders, expectOrganization } from "#app/lib/expected-organization.ts";

const policyRequests = vi.hoisted(() => [] as (Record<string, string> | undefined)[]);

vi.mock("#app/data/product.ts", () => ({
  getActiveOrgPolicy: async () => {
    policyRequests.push(expectedOrganizationHeaders());
    return { access: "enabled" };
  },
}));

vi.mock("#app/data/organization-access.ts", () => ({
  getActiveOrganizationAccess: async () => ({
    status: "available",
    organization: { id: "org-1", metadata: {} },
    memberRole: "owner",
    entryRedirect: undefined,
  }),
}));

import { Route } from "./-settings";

beforeEach(() => {
  policyRequests.length = 0;
});

test("names the organization it shows before reading its policy", async () => {
  // Left over from a page that showed another organization.
  expectOrganization({ organizationId: "org-2", userId: "user-1" });

  const beforeLoad = Route.options.beforeLoad as (options: unknown) => Promise<unknown>;
  await beforeLoad({
    context: {
      queryClient: new QueryClient(),
      session: {
        user: { id: "user-1" },
        session: { id: "session-1", activeOrganizationId: "org-1" },
      },
    },
    location: { href: "/settings/account/profile", pathname: "/settings/account/profile" },
    cause: "enter",
  });

  expect(policyRequests).toEqual([{ "x-everr-expected-organization": "org-1" }]);
});
