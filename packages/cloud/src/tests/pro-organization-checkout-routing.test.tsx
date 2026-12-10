import {
  productRouteFiles,
  requireVerifiedEmailForPage,
  sharedRouteModules,
} from "@everr/app/testing/routes";

vi.mock("@everr/app/data/organization-access", () => ({
  getActiveOrganizationAccess: vi.fn(),
}));

import { fakeExploreBackend } from "@everr/telemetry-explorer/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createFileRoute,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  complete: vi.fn(),
  select: vi.fn().mockResolvedValue({ error: null }),
}));
vi.mock("../data/organization-checkout", () => ({
  completeProOrganizationCheckout: mocks.complete,
}));
vi.mock("@everr/app/identity/client", () => ({
  authClient: {
    organization: { setActive: mocks.select },
  },
}));

let session: { user: { id: string; emailVerified: boolean } } | null = null;
for (const path of [
  ...productRouteFiles,
  ...Object.keys(import.meta.glob("../routes/**/*.{ts,tsx}")).map(
    (path) => new URL(path, import.meta.url).pathname,
  ),
]) {
  if (path.endsWith("/organizations.checkout.success.tsx") || path === sharedRouteModules.signedIn)
    continue;
  vi.doMock(path, () => ({
    Route:
      path === sharedRouteModules.root
        ? createRootRoute({
            beforeLoad: ({ location }) => {
              const context = { session, requireEmailVerification: true };
              requireVerifiedEmailForPage(context, location);
              return context;
            },
          })
        : createFileRoute()({}),
  }));
}
const { routeTree } = await import("@composition/routes");
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  session = null;
});

it.each([
  [
    "/cli/authorize?user_code=ABCD-EFGH&next=%2Flogs#confirm",
    "/cli/authorize?user_code=ABCD-EFGH&next=%2Flogs#confirm",
  ],
  [undefined, "/"],
  ["https://other.example", "/"],
  ["//other.example", "/"],
  ["/organization-setup", "/"],
])(
  "retains the checkout ID and safe destination (%s) through sign-in and organization completion",
  async (returnTo, destination) => {
    const checkoutId = "b8d32b2c-616f-4ff4-8b36-8c88b0a10837";
    const returnUrl = `/organizations/checkout/success?checkout_id=${checkoutId}${returnTo === undefined ? "" : `&returnTo=${encodeURIComponent(returnTo)}`}`;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createRouter({
      routeTree,
      context: { queryClient, explore: fakeExploreBackend() },
      history: createMemoryHistory({ initialEntries: [returnUrl] }),
    });
    await router.load();
    expect(router.state.location.pathname).toBe("/auth/sign-in");
    const search = new URLSearchParams(router.state.location.searchStr);
    expect(search.get("redirect")).toBe(returnUrl);
    expect(mocks.complete).not.toHaveBeenCalled();

    session = { user: { id: "owner", emailVerified: true } };
    mocks.complete.mockResolvedValue({
      status: "completed",
      organization: { id: "org", name: "Acme" },
    });
    const queryKey = ["panel-query", "usage"];
    queryClient.setQueryData(queryKey, [{ organization: "previous" }]);
    await router.navigate({ to: search.get("redirect") ?? "/" });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/organization-setup"));
    expect(mocks.complete).toHaveBeenCalledWith({ data: { checkoutId } });
    expect(mocks.select).toHaveBeenCalledWith({ organizationId: "org" });
    expect(screen.queryByRole("button", { name: "Open organization" })).toBeNull();
    const queryFn = vi.fn().mockResolvedValue([{ organization: "org" }]);
    expect(await queryClient.fetchQuery({ queryKey, queryFn, staleTime: Infinity })).toEqual([
      { organization: "org" },
    ]);
    expect(queryFn).toHaveBeenCalledOnce();
    expect(router.state.location.pathname).toBe("/organization-setup");
    expect(new URLSearchParams(router.state.location.searchStr).get("returnTo")).toBe(destination);
    queryClient.clear();
  },
);

it("shows the shared setup view while payment confirmation is pending", async () => {
  session = { user: { id: "owner", emailVerified: true } };
  mocks.complete.mockResolvedValue({ status: "pending" });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    routeTree,
    context: { queryClient, explore: fakeExploreBackend() },
    history: createMemoryHistory({
      initialEntries: ["/organizations/checkout/success?checkout_id=pending"],
    }),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("heading", { name: "Getting your space ready" })).toBeVisible();
  expect(screen.queryByText("Finalizing organization")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open organization" })).toBeNull();
  expect(mocks.select).not.toHaveBeenCalled();
  queryClient.clear();
});

it("requires verification before completing a paid checkout and preserves its full return URL", async () => {
  session = { user: { id: "owner", emailVerified: false } };
  const queryClient = new QueryClient();
  const returnUrl = "/organizations/checkout/success?checkout_id=paid&returnTo=%2Flogs";
  const router = createRouter({
    routeTree,
    context: { queryClient, explore: fakeExploreBackend() },
    history: createMemoryHistory({ initialEntries: [returnUrl] }),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  expect(router.state.location.pathname).toBe("/auth/verify-email");
  expect(new URLSearchParams(router.state.location.searchStr).get("redirect")).toBe(returnUrl);
  expect(mocks.complete).not.toHaveBeenCalled();
  expect(mocks.select).not.toHaveBeenCalled();
  queryClient.clear();
});
