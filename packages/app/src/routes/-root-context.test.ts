import { clearPersistentLocalCache } from "@everr/ui/lib/persistent-local-cache";
import {
  readPersistentLocalCache,
  seedPersistentLocalCache,
} from "@everr/ui/testing/persistent-local-cache";
import { QueryClient } from "@tanstack/react-query";
import { defaultParseSearch } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { Route } from "./__root";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  entry: { getEntryState: vi.fn() as ((...args: unknown[]) => unknown) | undefined },
  productClient: {
    entryRoutes: [],
    getEntryRedirect: vi.fn() as ((...args: unknown[]) => unknown) | undefined,
  },
  getCookie: vi.fn(),
  getRequestUrl: vi.fn(() => new URL("https://everr.example")),
  headers: new Headers(),
  requireEmailVerification: false,
  // Production renders no route on the server: only page-shell prerendering
  // and the dev server take the server branch.
  side: "client" as "server" | "client",
}));
vi.mock("@composition/entry", () => ({ entry: mocks.entry }));
vi.mock("@composition/client", () => ({ productClient: mocks.productClient }));
vi.mock("#app/lib/auth-providers.server.ts", () => ({
  socialProviders: { google: {} },
}));
vi.mock("#app/integrations/github/configuration.ts", () => ({
  getGithubConfiguration: () => ({}),
}));
vi.mock("#app/identity/server.ts", () => ({
  get requireEmailVerification() {
    return mocks.requireEmailVerification;
  },
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => mocks.headers,
  getRequestUrl: mocks.getRequestUrl,
  getCookie: mocks.getCookie,
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const handler = (fn: (options: unknown) => unknown) => fn;
    return { handler, validator: () => ({ handler }) };
  },
  createIsomorphicFn: () => ({
    server: (server: (options: unknown) => unknown) => ({
      client: (client: (options: unknown) => unknown) => (options: unknown) =>
        (mocks.side === "server" ? server : client)(options),
    }),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.side = "client";
  mocks.requireEmailVerification = false;
  mocks.entry.getEntryState = vi.fn(() => Promise.resolve({ setupRequired: false }));
  mocks.productClient.getEntryRedirect = vi.fn();
  vi.stubEnv("TSS_PRERENDERING", "false");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await clearPersistentLocalCache();
  vi.unstubAllGlobals();
});

async function loadContext(href = "/", queryClient = new QueryClient()) {
  const { pathname, search: searchStr } = new URL(href, "https://everr.example");
  return (Route.options.beforeLoad as (options: unknown) => unknown)({
    location: { pathname, href, searchStr, search: defaultParseSearch(searchStr) },
    context: { queryClient },
  });
}

const unverifiedSession = {
  user: { id: "user-1", emailVerified: false },
  session: { id: "session-1", activeOrganizationId: null },
};

it("resolves the session, consent and entry state before auth guards run", async () => {
  const session = { user: { id: "user-1" }, session: { id: "session-1" } };
  mocks.getSession.mockResolvedValue(session);
  mocks.getCookie.mockReturnValue("granted");

  expect(await loadContext()).toEqual({
    session,
    consent: "granted",
    emailEnabled: true,
    requireEmailVerification: false,
    googleSignInEnabled: true,
    githubEnabled: true,
    entryState: { setupRequired: false },
  });
  expect(mocks.getSession).toHaveBeenCalledWith({ headers: mocks.headers });
});

it("keeps signed-out requests signed out", async () => {
  mocks.getSession.mockResolvedValue(null);
  mocks.getCookie.mockReturnValue(undefined);

  expect(await loadContext()).toMatchObject({ session: null, consent: undefined });
  expect(mocks.getSession).toHaveBeenCalledOnce();
});

it.each([
  "/logs?service=api#results",
  "/device?user_code=ABCD1234",
  "/invite/invitation-123",
  "/settings/account/profile",
])("requires Cloud email verification before loading %s", async (href) => {
  mocks.requireEmailVerification = true;
  mocks.getSession.mockResolvedValue(unverifiedSession);

  await expect(loadContext(href)).rejects.toMatchObject({
    options: { to: "/auth/verify-email", search: { redirect: href }, replace: true },
  });
});

it.each(["client", "server"] as const)(
  "keeps the original signed MCP query on the %s",
  async (side) => {
    mocks.side = side;
    mocks.requireEmailVerification = true;
    mocks.getSession.mockResolvedValue(unverifiedSession);
    const href = "/mcp/consent?client_id=client&scope=observability%3Aread+offline_access";
    const rawHref = `${href}&ba_param=client_id&ba_param=scope&code_challenge=challenge&sig=signed`;
    const url = new URL(rawHref, "https://everr.example");
    if (side === "client") vi.stubGlobal("window", { location: url });
    else mocks.getRequestUrl.mockReturnValueOnce(url);

    await expect(loadContext(href)).rejects.toMatchObject({
      options: { to: "/auth/verify-email", search: { redirect: rawHref } },
    });
  },
);

it.each(["/auth/verify-email", "/auth/forgot-password", "/auth/reset-password?token=example"])(
  "keeps %s available to an unverified Cloud session",
  async (href) => {
    mocks.requireEmailVerification = true;
    mocks.getSession.mockResolvedValue(unverifiedSession);

    await expect(loadContext(href)).resolves.toMatchObject({ session: unverifiedSession });
  },
);

it.each([
  { visitor: "a signed-out Cloud visitor", cloud: true, session: null },
  {
    visitor: "a verified Cloud user",
    cloud: true,
    session: { ...unverifiedSession, user: { id: "user-1", emailVerified: true } },
  },
  { visitor: "an unverified self-hosted user", cloud: false, session: unverifiedSession },
])("leaves /logs accessible for $visitor", async ({ cloud, session }) => {
  mocks.requireEmailVerification = cloud;
  mocks.getSession.mockResolvedValue(session);

  await expect(loadContext("/logs")).resolves.toMatchObject({ session });
});

it("generates the prerendered shell without looking up runtime data", async () => {
  mocks.side = "server";
  vi.stubEnv("TSS_PRERENDERING", "true");

  expect(await loadContext()).toEqual({
    session: null,
    consent: undefined,
    emailEnabled: false,
    requireEmailVerification: false,
    googleSignInEnabled: false,
    githubEnabled: false,
  });
  expect(mocks.getSession).not.toHaveBeenCalled();
  expect(mocks.getCookie).not.toHaveBeenCalled();
  expect(mocks.entry.getEntryState).not.toHaveBeenCalled();
});

it.each([{ href: "/setup" }, { to: "/" }])(
  "applies the application's redirect %j with history replacement",
  async (entryRedirect) => {
    mocks.productClient.getEntryRedirect = vi.fn(() => entryRedirect);
    await expect(loadContext("/some-path")).rejects.toMatchObject({
      options: { ...entryRedirect, replace: true },
    });
    expect(mocks.productClient.getEntryRedirect).toHaveBeenCalledWith(
      { setupRequired: false },
      "/some-path",
    );
  },
);

it("decides the entry redirect on every navigation from state read once", async () => {
  const queryClient = new QueryClient();
  mocks.getSession.mockResolvedValue({ user: { id: "user-1" }, session: { id: "session-1" } });
  mocks.productClient.getEntryRedirect = vi.fn((_state, pathname) =>
    pathname === "/setup" ? { to: "/" } : undefined,
  );

  await loadContext("/metrics", queryClient);
  await loadContext("/logs", queryClient);
  await expect(loadContext("/setup", queryClient)).rejects.toMatchObject({
    options: { to: "/" },
  });

  expect(mocks.getSession).toHaveBeenCalledOnce();
  expect(mocks.entry.getEntryState).toHaveBeenCalledOnce();
});

it("never redirects in applications without entry decisions", async () => {
  mocks.entry.getEntryState = undefined;
  mocks.productClient.getEntryRedirect = undefined;

  expect(await loadContext("/setup")).toMatchObject({ entryState: undefined });
});

it.each([
  { signedIn: false, kept: undefined },
  { signedIn: true, kept: ["checkout"] },
])(
  "removes what the browser stored when a page loads without a session (signed in: $signedIn)",
  async ({ signedIn, kept }) => {
    vi.stubGlobal("window", {});
    await seedPersistentLocalCache([[["dashboards", "list", ""], ["checkout"]]]);
    mocks.getSession.mockResolvedValue(
      signedIn ? { user: { id: "user-1" }, session: { id: "session-1" } } : null,
    );

    await loadContext("/auth/sign-in");
    await new Promise((resolve) => setTimeout(resolve, 20));

    await vi.waitFor(async () =>
      expect(await readPersistentLocalCache(["dashboards", "list", ""])).toEqual(kept),
    );
  },
);
