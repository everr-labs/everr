vi.mock("@everr/app/data/organization-access", () => ({
  getActiveOrganizationAccess: vi.fn(),
}));

import { fakeExploreBackend } from "@everr/telemetry-explorer/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createFileRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  googleEnabled: true,
  emailEnabled: false,
  requireEmailVerification: false,
  session: null as {
    user: { id: string; name: string; email: string; emailVerified: boolean };
    session: { activeOrganizationId: null };
  } | null,
  signup: vi.fn(),
  social: vi.fn(),
  verification: vi.fn(),
  creationOptions: vi.fn(async () => ({ canCreateHobby: true })),
  refetch: () => Promise.resolve(),
}));
// jsdom has no canvas renderer; keep the real welcome layout mounted.
vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
vi.mock("@everr/app/identity/client", () => ({
  authClient: {
    signUp: { email: mocks.signup },
    signIn: { social: mocks.social },
    sendVerificationEmail: mocks.verification,
    useListOrganizations: () => ({
      data: [],
      isPending: false,
      isRefetching: false,
      error: null,
      refetch: mocks.refetch,
    }),
  },
}));
vi.mock("../../data/organizations", () => ({
  getOrganizationCreationOptions: mocks.creationOptions,
}));
vi.mock("@everr/app/data/invite", async () => {
  const resolver = await import("@everr/app/data/invite-resolver");
  return {
    resolveInvitationLoader: resolver.resolveInvitationLoader,
    lookupInvitation: async () => ({
      status: "pending",
      organizationId: "pro-org",
      organizationName: "Acme Pro",
      invitedEmail: "invited@example.com",
      inviterName: "Owner",
      role: "member",
    }),
    isMemberOfOrg: async () => ({ isMember: false }),
  };
});

import { productRouteFiles, sharedRouteModules } from "@everr/app/testing/routes";

const sourceModule = (path: string) => new URL(path, import.meta.url).pathname;
const retained = new Set([
  sharedRouteModules.welcome,
  sharedRouteModules.guest,
  sharedRouteModules.signup,
  sharedRouteModules.invitation,
  sharedRouteModules.signedIn,
  sharedRouteModules.verification,
  sourceModule("../../routes/_welcome/_signedIn/_organization.tsx"),
  sourceModule("../../routes/_welcome/_signedIn/_organization/organization-setup.tsx"),
  sourceModule("../../routes/_welcome/_signedIn/choose-organization.tsx"),
  sourceModule("../../routes/_welcome/_signedIn/create-organization.tsx"),
]);
for (const path of [
  ...productRouteFiles,
  ...Object.keys(import.meta.glob("../../routes/**/*.{ts,tsx}")).map(sourceModule),
]) {
  if (retained.has(path)) continue;
  vi.doMock(path, () => {
    if (path !== sharedRouteModules.root) return { Route: createFileRoute()({}) };
    const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
      beforeLoad: () => ({
        session: mocks.session,
        googleSignInEnabled: mocks.googleEnabled,
        emailEnabled: mocks.emailEnabled,
        requireEmailVerification: mocks.requireEmailVerification,
      }),
      component: function Component() {
        const { queryClient } = Route.useRouteContext();
        return (
          <QueryClientProvider client={queryClient}>
            <Outlet />
          </QueryClientProvider>
        );
      },
    });
    return { Route };
  });
}
const { routeTree } = await import("@composition/routes");

function signUpInvitedUser() {
  mocks.session = {
    user: {
      id: "invited-user",
      name: "Invited User",
      email: "invited@example.com",
      emailVerified: false,
    },
    session: { activeOrganizationId: null },
  };
  return { error: null };
}

beforeEach(() => {
  window.sessionStorage.clear();
  mocks.googleEnabled = true;
  mocks.emailEnabled = false;
  mocks.requireEmailVerification = false;
  mocks.session = null;
  mocks.signup.mockReset().mockImplementation(async () => signUpInvitedUser());
  mocks.social.mockReset();
  mocks.verification.mockReset().mockResolvedValue({ error: null });
  mocks.creationOptions.mockClear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => vi.useRealTimers());

function invitationSignupRouter(initialEntry = "/invite/invitation-123") {
  const queryClient = new QueryClient();
  return createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: [initialEntry],
    }),
    context: { queryClient, explore: fakeExploreBackend() },
  });
}

it.each([
  { provider: "email", emailEnabled: false },
  { provider: "google", emailEnabled: false },
  { provider: "email", emailEnabled: true },
])(
  "returns an invited $provider signup to acceptance (email enabled: $emailEnabled)",
  async ({ provider, emailEnabled }) => {
    mocks.emailEnabled = emailEnabled;
    mocks.googleEnabled = provider === "google";
    const router = invitationSignupRouter();
    mocks.social.mockImplementation(async (options) => {
      signUpInvitedUser();
      await router.navigate({ href: options.callbackURL });
      return { error: null };
    });
    render(<RouterProvider router={router} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Create account" }));
    await screen.findByRole("heading", { name: "Create your account" });
    expect(screen.getByLabelText("Email")).toHaveValue("invited@example.com");
    /* oxlint-disable vitest/no-conditional-expect -- The test table covers each signup and verification mode, with shared acceptance assertions afterward. */
    if (provider === "email") {
      expect(screen.queryByRole("button", { name: "Sign up with Google" })).toBeNull();
      expect(screen.queryByText("or")).toBeNull();
      await user.type(screen.getByLabelText("Name"), "Invited User");
      await user.type(screen.getByLabelText("Password"), "test-password-123");
      await user.click(screen.getByRole("button", { name: "Sign up" }));
    } else {
      await user.click(screen.getByRole("button", { name: "Sign up with Google" }));
    }
    /* oxlint-enable vitest/no-conditional-expect */
    /* oxlint-disable vitest/no-conditional-expect -- The test table covers each signup and verification mode, with shared acceptance assertions afterward. */
    if (emailEnabled) {
      await screen.findByRole("heading", { name: "Verify your email" });
      expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Send verification email" }));
      expect(mocks.verification).toHaveBeenCalledWith({
        email: "invited@example.com",
        callbackURL: "/invite/invitation-123",
      });
      expect(await screen.findByRole("status")).toHaveTextContent("Check your inbox");
      if (!mocks.session) throw new Error("Missing invited session");
      mocks.session.user.emailVerified = true;
      await router.invalidate();
    }
    /* oxlint-enable vitest/no-conditional-expect */
    expect(await screen.findByRole("button", { name: "Accept" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Decline" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/invite/invitation-123");
    expect(screen.queryByRole("heading", { name: "Let's get you settled" })).toBeNull();
    expect(screen.queryByLabelText("Organization name")).toBeNull();
  },
);

it("keeps an invited email signup signed out until verification returns it to the invitation", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  mocks.emailEnabled = true;
  mocks.requireEmailVerification = true;
  mocks.googleEnabled = false;
  mocks.signup.mockResolvedValue({ data: { token: null }, error: null });
  const router = invitationSignupRouter();
  render(<RouterProvider router={router} />);

  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Create account" }));
  await user.type(await screen.findByLabelText("Name"), "Invited User");
  await user.type(screen.getByLabelText("Password"), "test-password-123");
  await user.click(screen.getByRole("button", { name: "Sign up" }));

  expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect(mocks.signup).toHaveBeenCalledWith(
    expect.objectContaining({ callbackURL: "/invite/invitation-123" }),
  );
  expect(screen.getByLabelText("Email")).toHaveValue("invited@example.com");
  expect(screen.getByRole("button", { name: "Send again in 30 seconds" })).toBeDisabled();
  expect(mocks.verification).not.toHaveBeenCalled();

  act(() => {
    vi.advanceTimersByTime(30_000);
  });
  await user.click(screen.getByRole("button", { name: "Send verification email" }));
  expect(mocks.verification).toHaveBeenCalledWith({
    email: "invited@example.com",
    callbackURL: "/auth/verify-email?redirect=%2Finvite%2Finvitation-123&callback=true",
  });
  expect(await screen.findByRole("status")).toHaveTextContent("Check your inbox");

  signUpInvitedUser();
  if (!mocks.session) throw new Error("Missing invited session");
  mocks.session.user.emailVerified = true;
  await router.navigate({
    href: "/auth/verify-email?redirect=%2Finvite%2Finvitation-123&callback=true",
  });
  expect(await screen.findByRole("button", { name: "Accept" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/invite/invitation-123");
});

it("applies the same cooldown to resending from a Cloud invitation with a legacy session", async () => {
  mocks.emailEnabled = true;
  mocks.requireEmailVerification = true;
  signUpInvitedUser();
  render(<RouterProvider router={invitationSignupRouter()} />);

  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Send verification email" }));
  expect(await screen.findByRole("button", { name: "Send again in 30 seconds" })).toBeDisabled();
});

it("verifies before loading the workspace creation form and returns to it with a safe destination", async () => {
  mocks.requireEmailVerification = true;
  signUpInvitedUser();
  const router = invitationSignupRouter("/create-organization?returnTo=%2F%2Fexample.com");
  render(<RouterProvider router={router} />);

  expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeVisible();
  expect(screen.queryByLabelText("Organization name")).toBeNull();
  expect(mocks.creationOptions).not.toHaveBeenCalled();

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Send verification email" }));
  expect(mocks.verification).toHaveBeenCalledWith({
    email: "invited@example.com",
    callbackURL: "/auth/verify-email?createOrganization=true&callback=true",
  });
  if (!mocks.session) throw new Error("Missing session");
  mocks.session.user.emailVerified = true;
  await router.navigate({ href: "/auth/verify-email?createOrganization=true&callback=true" });

  expect(await screen.findByLabelText("Organization name")).toBeVisible();
  expect(router.state.location.pathname).toBe("/create-organization");
  expect(router.state.location.search.returnTo).toBe("/");
});

it("asks an unverified user in the empty organization picker to verify before showing the form", async () => {
  mocks.requireEmailVerification = true;
  signUpInvitedUser();
  const returnTo = "/logs?service=api#results";
  const router = invitationSignupRouter(
    `/choose-organization?returnTo=${encodeURIComponent(returnTo)}`,
  );
  render(<RouterProvider router={router} />);

  await screen.findByText(/You're not part of an organization/);
  expect(screen.queryByLabelText("Organization name")).toBeNull();
  expect(mocks.creationOptions).not.toHaveBeenCalled();
  const user = userEvent.setup();
  await user.click(screen.getByRole("link", { name: "Create organization" }));
  expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeVisible();
  expect(router.state.location.search.redirect).toBe(returnTo);

  if (!mocks.session) throw new Error("Missing session");
  mocks.session.user.emailVerified = true;
  await router.navigate({
    href: `/auth/verify-email?redirect=${encodeURIComponent(returnTo)}&createOrganization=true&callback=true`,
  });
  expect(await screen.findByLabelText("Organization name")).toBeVisible();
  expect(router.state.location.search.returnTo).toBe(returnTo);
});

vi.mock("../../organization-provisioning/actions", () => ({
  completeOrganizationSetup: vi.fn().mockResolvedValue(undefined),
  getOrganizationProvisioningStatus: vi.fn().mockResolvedValue(null),
  retryOrganizationProvisioning: vi.fn(),
}));
