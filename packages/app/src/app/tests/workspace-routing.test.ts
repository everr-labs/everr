import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("#app/data/organization-access.ts", () => ({
  getActiveOrganizationAccess: vi.fn(),
}));

import { Route } from "#app/app/routes/_welcome/_signedIn/access-required.tsx";
import { getActiveOrganizationAccess } from "#app/data/organization-access.ts";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getActiveOrganizationAccess).mockResolvedValue({
    status: "missing",
  });
});

const openAccessPage = () =>
  (Route.options.beforeLoad as (args: unknown) => unknown)({
    search: { returnTo: "/logs?service=api#results" },
    context: {
      queryClient: new QueryClient(),
      session: {
        user: { id: "user" },
        session: { id: "session", activeOrganizationId: "workspace" },
      },
    },
  });

it("keeps users without membership on the access page", async () => {
  await expect(openAccessPage()).resolves.toBeUndefined();
});

it("returns members to their destination once access is available", async () => {
  vi.mocked(getActiveOrganizationAccess).mockResolvedValue({
    status: "available",
    organization: { id: "workspace", name: "Acme", metadata: null },
    memberRole: "member",
    entryRedirect: undefined,
  });
  await expect(openAccessPage()).rejects.toMatchObject({
    options: { href: "/logs?service=api#results", replace: true },
  });
});
