import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Route as SignInRoute } from "../_guest/auth/sign-in";
import { Route as VerifyEmailRoute } from "./verify-email";

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  social: vi.fn(),
  sendVerificationEmail: vi.fn(),
}));

vi.mock("#app/lib/auth-client.ts", () => ({
  authClient: {
    signIn: { email: mocks.signIn, social: mocks.social },
    sendVerificationEmail: mocks.sendVerificationEmail,
  },
}));

const device = "/device?user_code=ABCD";
const mcpLoginQuery =
  "?client_id=client&scope=openid%20mcp&state=state&sig=signature&code_challenge=challenge&ba_param=client_id&ba_param=scope";
const consent = `/mcp/consent${mcpLoginQuery}`;
const member = { email: "member@example.com", emailVerified: false };

beforeEach(() => {
  window.sessionStorage.clear();
  mocks.signIn.mockReset();
  mocks.social.mockReset();
  mocks.sendVerificationEmail.mockReset().mockResolvedValue({ error: null });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => vi.useRealTimers());

function renderAuth(initialEntry: string, user?: typeof member) {
  const queryClient = new QueryClient();
  const root = createRootRoute({
    beforeLoad: () => ({
      session: user ? { user } : null,
      requireEmailVerification: true,
      googleSignInEnabled: true,
    }),
    component: Outlet,
  });
  const welcome = createRoute({ getParentRoute: () => root, id: "_welcome", component: Outlet });
  const guest = createRoute({ getParentRoute: () => welcome, id: "_guest", component: Outlet });
  VerifyEmailRoute.update({
    getParentRoute: () => welcome,
    id: "/auth/verify-email",
    path: "/auth/verify-email",
  } as Parameters<typeof VerifyEmailRoute.update>[0]);
  SignInRoute.update({
    getParentRoute: () => guest,
    id: "/auth/sign-in",
    path: "/auth/sign-in",
  } as Parameters<typeof SignInRoute.update>[0]);
  const routeTree = root.addChildren([
    welcome.addChildren([VerifyEmailRoute, guest.addChildren([SignInRoute])]),
    createRoute({ getParentRoute: () => root, path: "/device", component: () => "Device" }),
    createRoute({
      getParentRoute: () => root,
      path: "/mcp/consent",
      validateSearch: (search) => search,
      component: () => "MCP consent",
    }),
  ]);
  const history = createMemoryHistory({ initialEntries: [initialEntry] });
  const router = createRouter({ routeTree, history });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, ...view };
}

it("keeps the device destination after a password sign-in requires verification and the page reloads", async () => {
  mocks.signIn.mockResolvedValue({ error: { code: "EMAIL_NOT_VERIFIED" } });
  const { router, unmount } = renderAuth(`/auth/sign-in?redirect=${encodeURIComponent(device)}`);
  const user = userEvent.setup();

  await user.type(await screen.findByLabelText("Email"), member.email);
  await user.type(screen.getByLabelText("Password"), "test-password-123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeVisible();
  expect(screen.queryByText(/sign in with Google again/)).toBeNull();
  expect(screen.getByLabelText("Email")).toHaveValue(member.email);
  const pendingPage = router.state.location.href;
  expect(pendingPage).not.toContain(member.email);
  unmount();

  renderAuth(pendingPage);
  await user.type(await screen.findByLabelText("Email"), member.email);
  await user.click(screen.getByRole("button", { name: "Send verification email" }));

  expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
    email: member.email,
    callbackURL: `/auth/verify-email?redirect=${encodeURIComponent(device)}&callback=true`,
  });
  expect(await screen.findByRole("status")).toHaveTextContent("If this address needs verification");
});

it("carries an MCP consent destination through a Google verification callback", async () => {
  const { router } = renderAuth(`/auth/sign-in${mcpLoginQuery}`);
  mocks.social.mockImplementation(async ({ errorCallbackURL }) => {
    await router.navigate({ href: `${errorCallbackURL}&error=email_not_verified` });
    return { error: null };
  });

  const user = userEvent.setup();
  const google = await screen.findByRole("button", { name: "Sign in with Google" });
  expect(router.history.location.search).toBe(mcpLoginQuery);
  await user.click(google);
  expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeVisible();
  expect(screen.getByText(/sign in with Google again/)).toBeVisible();
  await user.type(screen.getByLabelText("Email"), member.email);
  await user.click(screen.getByRole("button", { name: "Send verification email" }));
  await screen.findByRole("status");
  const callbackURL = `/auth/verify-email?redirect=${encodeURIComponent(consent)}&callback=true`;
  expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({ email: member.email, callbackURL });
});

it("keeps the OAuth provider's redirect after a verified password sign-in", async () => {
  mocks.signIn.mockResolvedValue({ data: { redirect: true, url: consent }, error: null });
  const { router } = renderAuth(`/auth/sign-in${mcpLoginQuery}`);
  const navigate = vi.spyOn(router, "navigate");
  const user = userEvent.setup();

  await user.type(await screen.findByLabelText("Email"), member.email);
  await user.type(screen.getByLabelText("Password"), "test-password-123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));

  expect(mocks.signIn).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
});

it("keeps explicit creation when a verification callback needs a new password sign-in", async () => {
  const callbackURL = "/auth/verify-email?redirect=%2Flogs&createOrganization=true&callback=true";
  mocks.signIn.mockResolvedValue({ error: { code: "EMAIL_NOT_VERIFIED" } });
  const { router } = renderAuth(callbackURL);
  const user = userEvent.setup();

  await user.type(await screen.findByLabelText("Email"), member.email);
  await user.type(screen.getByLabelText("Password"), "test-password-123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));

  expect(mocks.signIn).toHaveBeenCalledWith({
    email: member.email,
    password: "test-password-123",
    callbackURL,
  });
  expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeVisible();
  expect(router.state.location.search).toMatchObject({
    redirect: "/logs",
    createOrganization: true,
  });
});

it("keeps repeated signed parameters in the consent document URL", async () => {
  const { router } = renderAuth(consent, { ...member, emailVerified: true });

  expect(await screen.findByText("MCP consent")).toBeVisible();
  expect(router.history.location.search).toBe(mcpLoginQuery);
});

it("keeps password sign-in available when Google cannot link the local account", async () => {
  renderAuth(`/auth/sign-in?redirect=${encodeURIComponent(device)}&error=account_not_linked`);

  expect(await screen.findByRole("alert")).toHaveTextContent("couldn't link your Google account");
  expect(screen.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Forgot password?" })).toBeVisible();
});

it("keeps a resend cooldown for that email across a reload and allows a different email", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const { unmount } = renderAuth("/auth/verify-email");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email"), member.email);
  await user.click(screen.getByRole("button", { name: "Send verification email" }));

  expect(await screen.findByRole("button", { name: "Send again in 30 seconds" })).toBeDisabled();
  unmount();

  renderAuth("/auth/verify-email");
  const email = await screen.findByLabelText("Email");
  await user.type(email, member.email.toUpperCase());
  expect(screen.getByRole("button", { name: "Send again in 30 seconds" })).toBeDisabled();

  await user.clear(email);
  await user.type(email, "different@example.com");
  expect(screen.getByRole("button", { name: "Send verification email" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Send verification email" }));
  await screen.findByRole("button", { name: "Send again in 30 seconds" });

  await user.clear(email);
  await user.type(email, member.email);
  expect(screen.getByRole("button", { name: "Send again in 30 seconds" })).toBeDisabled();
  expect(mocks.sendVerificationEmail).toHaveBeenCalledTimes(2);

  act(() => {
    vi.advanceTimersByTime(30_000);
  });
  expect(screen.getByRole("button", { name: "Send verification email" })).toBeEnabled();
});

it.each([
  ["TOKEN_EXPIRED", "has expired"],
  ["INVALID_TOKEN", "is invalid"],
])("recovers a %s link with an existing unverified session", async (error, message) => {
  renderAuth(`/auth/verify-email?callback=true&error=${error}&redirect=%2F%2Fexample.com`, member);

  expect(
    await screen.findByText(`This verification link ${message}. Request a new one below.`),
  ).toBeVisible();
  expect(screen.getByLabelText("Email")).toHaveValue(member.email);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Send verification email" }));
  expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
    email: member.email,
    callbackURL: "/auth/verify-email?callback=true",
  });
});
