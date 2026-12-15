import type { Database } from "@everr/app/db/database";
import {
  account,
  deviceCode,
  invitation,
  member,
  organization,
  session,
  user,
} from "@everr/app/db/schema";
import { createApplicationAuth } from "@everr/app/identity/module";
import { withTransactionReads } from "@everr/app/identity/testing/transaction-reads";
import {
  createTestDatabase,
  type TestDatabase,
} from "@everr/app/server/alerting/testing/pglite-database";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { createAutomaticOrganizationSessionHook } from "../../auto-org.server";
import { metadataFor } from "../../billing/attempts";
import { polarProductIdForPlan } from "../../billing/catalog.server";
import { createBillingModule } from "../../billing/module";
import type { Checkout, PolarGateway, Subscription } from "../../billing/types";
import { organizationBilling, proOrganizationCheckout } from "../../db/schema";
import { PROVISION_ORGANIZATION_TASK } from "../../organization-provisioning/jobs";
import { cloudTestMigrations } from "../../testing/migrations";
import { ORGANIZATION_CREATION_COOKIE } from "../../organization-provisioning/continuation.server";
import { createVerifiedSessionOnboardingPlugin } from "../onboarding";
import { identity } from "./identity";

vi.mock("../../billing/server", () => ({
  billing: { beforeMembershipChange: async () => {}, afterMembershipChange: async () => {} },
}));
vi.mock("../../billing/auth-plugin.server", () => ({
  billingAuthPlugin: () => ({ id: "test-billing" }),
}));
vi.mock("../../billing/lock.server", () => ({
  withBillingRequest: (run: () => Promise<unknown>) => run(),
  lockAccountDeletion: async () => {},
  lockUserLifecycle: vi.fn(),
}));
vi.mock("../../organization-provisioning/fast-path", () => ({
  waitForOrganizationProvisioning: async () => false,
}));

import { lockUserLifecycle } from "../../billing/lock.server";

const origin = "http://localhost:3000";
const password = "cloud-verification-test-password";
const verificationEmails: string[] = [];
const recoveryEmails: string[] = [];
let fixture: TestDatabase;
let auth: ReturnType<typeof createAuth>;

beforeAll(async () => {
  fixture = await createTestDatabase(cloudTestMigrations);
});
afterAll(async () => fixture?.close());
beforeEach(async () => {
  verificationEmails.length = 0;
  recoveryEmails.length = 0;
  vi.mocked(lockUserLifecycle).mockReset();
  await fixture.truncate();
  auth = createAuth();
});

function createAuth(legacy = false) {
  const database = withTransactionReads(fixture.db as unknown as Database);
  // Production keeps ownership locked on one connection and creates the
  // organization on another. PGlite only has one connection.
  const onboardingDatabase = Object.assign(Object.create(fixture.db), {
    transaction: (run: (executor: typeof fixture.db) => Promise<unknown>) => run(fixture.db),
  }) as Database;
  return createApplicationAuth(
    {
      ...identity,
      ...(legacy && { requireEmailVerification: false }),
      provider: {
        ...identity.provider,
        authPlugins: (createOrganization) => [
          createVerifiedSessionOnboardingPlugin(
            (body) => createOrganization({ body }),
            onboardingDatabase,
          ),
        ],
        createSessionOnboardingHook: (createOrganization) =>
          legacy
            ? async () => {}
            : createAutomaticOrganizationSessionHook(createOrganization, onboardingDatabase),
      },
    },
    {
      database,
      baseURL: origin,
      secret: "cloud-email-verification-secret-long-enough",
      mcpRedirectAllowlist: [],
      socialProviders: { google: { clientId: "test-client", clientSecret: "test-secret" } },
      events: { async publish() {} },
      email: {
        enabled: true,
        sendInvitation() {},
        sendPasswordReset({ url }) {
          recoveryEmails.push(url);
        },
        sendVerification({ url }) {
          verificationEmails.push(url);
        },
      },
      canInviteMembers: async () => true,
    },
  );
}

function request(
  path: string,
  body?: Record<string, unknown>,
  credentials?: string | Headers,
  application = auth,
) {
  const headers = new Headers(
    typeof credentials === "string" ? { cookie: credentials } : credentials,
  );
  headers.set("origin", origin);
  if (body) headers.set("content-type", "application/json");
  return application.handler(
    new Request(new URL(path, `${origin}/api/auth/`), {
      method: body ? "POST" : "GET",
      headers,
      body: body && JSON.stringify(body),
    }),
  );
}

function sessionCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("better-auth.session_token="))
    ?.split(";")[0];
}

function redirectLocation(response: Response) {
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location")!, origin);
}

function emailedVerificationUrl() {
  const url = verificationEmails.at(-1);
  if (!url) throw new Error("Missing verification email");
  return url;
}

async function provisioningJobs() {
  return (
    await fixture.client.query<{ task_identifier: string }>(
      "SELECT task_identifier FROM graphile_worker.jobs",
    )
  ).rows.map((row) => row.task_identifier);
}

const googleDestination = "/mcp/consent?client_id=client&scope=openid";

async function completeGoogleSignIn(
  email: string,
  emailVerified?: boolean,
  application = auth,
  callbackURL = `${origin}${googleDestination}`,
  currentSessionCookie?: string,
) {
  const destination = new URL(callbackURL, origin);
  const started = await request(
    "sign-in/social",
    {
      provider: "google",
      callbackURL,
      errorCallbackURL: `/auth/sign-in?${new URLSearchParams({ redirect: `${destination.pathname}${destination.search}` })}`,
    },
    currentSessionCookie,
    application,
  );
  expect(started.status).toBe(200);
  const authorizationUrl = new URL((await started.json()).url);
  const state = authorizationUrl.searchParams.get("state");
  if (!state) throw new Error("Missing Google OAuth state");
  const cookie = [
    currentSessionCookie,
    ...started.headers.getSetCookie().map((value) => value.split(";")[0]),
  ]
    .filter(Boolean)
    .join("; ");
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const profile = {
    sub: "google-test-account",
    name: "Google User",
    email,
    email_verified: emailVerified,
  };
  const tokenExchange = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : input.toString();
    expect(url).toBe("https://oauth2.googleapis.com/token");
    return Response.json({
      access_token: "google-test-token",
      id_token: `${encode({ alg: "RS256" })}.${encode(profile)}.test-signature`,
    });
  });
  try {
    return await request(
      `callback/google?${new URLSearchParams({ state, code: "test-authorization-code" })}`,
      undefined,
      cookie,
      application,
    );
  } finally {
    tokenExchange.mockRestore();
  }
}

it("signs a new Google account in immediately when Google verifies its email", async () => {
  const signedIn = await completeGoogleSignIn("google-verified@example.test", true);
  expect(redirectLocation(signedIn).href).toBe(`${origin}${googleDestination}`);
  expect(sessionCookie(signedIn)).toBeDefined();
  const [created] = await fixture.db.select().from(organization);
  expect(
    await (await request("get-session", undefined, sessionCookie(signedIn))).json(),
  ).toMatchObject({
    user: { emailVerified: true },
    session: { activeOrganizationId: created.id },
  });
  expect(verificationEmails).toEqual([]);
  expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
});

it("keeps explicit workspace creation when Google signs in after verification", async () => {
  const email = "google-workspace-choice@example.test";
  const callbackURL = "/auth/verify-email?redirect=%2Flogs&createOrganization=true&callback=true";
  await completeGoogleSignIn(email, true, createAuth(true));

  const signedIn = await completeGoogleSignIn(email, true, auth, callbackURL);
  expect(redirectLocation(signedIn).href).toBe(new URL(callbackURL, origin).href);
  expect(
    await (await request("get-session", undefined, sessionCookie(signedIn))).json(),
  ).toMatchObject({
    user: { email, emailVerified: true },
    session: { activeOrganizationId: null },
  });
  expect(await fixture.db.select().from(organization)).toEqual([]);
  expect(await provisioningJobs()).toEqual([]);
});

it("retries sign-in after Google verifies an already-linked legacy account", async () => {
  const email = "google-legacy@example.test";
  const legacy = await completeGoogleSignIn(email, false, createAuth(true));
  expect(sessionCookie(legacy)).toBeDefined();
  const [existing] = await fixture.db.select().from(user);
  expect(existing.emailVerified).toBe(false);
  await fixture.db.update(user).set({ name: "Local name" }).where(eq(user.id, existing.id));
  verificationEmails.length = 0;

  // Better Auth 1.7.12 stores Google's new verification status but still
  // checks the previously loaded user for this sign-in attempt.
  const first = await completeGoogleSignIn(email, true, auth, undefined, sessionCookie(legacy));
  const firstRedirect = redirectLocation(first);
  expect(firstRedirect.pathname).toBe("/auth/sign-in");
  expect(firstRedirect.searchParams.get("error")).toBe("email_not_verified");
  expect(firstRedirect.searchParams.get("redirect")).toBe(googleDestination);
  expect(sessionCookie(first)).toBeUndefined();
  expect(await fixture.db.select().from(user)).toEqual([
    expect.objectContaining({ id: existing.id, emailVerified: true, name: "Local name" }),
  ]);
  expect(await fixture.db.select().from(session)).toHaveLength(1);
  expect(verificationEmails).toEqual([]);
  expect(await provisioningJobs()).toEqual([]);

  const second = await completeGoogleSignIn(email, true);
  expect(redirectLocation(second).href).toBe(`${origin}${googleDestination}`);
  expect(sessionCookie(second)).toBeDefined();
  expect(
    await (await request("get-session", undefined, sessionCookie(second))).json(),
  ).toMatchObject({ user: { id: existing.id, emailVerified: true, name: "Local name" } });
  expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
});

it.each([false, undefined])(
  "requires email verification for a new Google account with email_verified=%s",
  async (claim) => {
    const email = "google-pending@example.test";
    const denied = await completeGoogleSignIn(email, claim);
    const redirect = redirectLocation(denied);
    expect(redirect.pathname).toBe("/auth/sign-in");
    expect(redirect.searchParams.get("error")).toBe("email_not_verified");
    expect(redirect.searchParams.get("redirect")).toBe(googleDestination);
    expect(sessionCookie(denied)).toBeUndefined();
    expect(await fixture.db.select().from(user)).toEqual([
      expect.objectContaining({ email, emailVerified: false }),
    ]);
    expect(await fixture.db.select().from(session)).toEqual([]);
    expect(await provisioningJobs()).toEqual([]);

    expect(verificationEmails).toHaveLength(1);
    const firstCallback = new URL(emailedVerificationUrl()).searchParams.get("callbackURL");
    expect(new URL(firstCallback!, origin).searchParams.get("redirect")).toBe(googleDestination);
    const resend = await request("send-verification-email", { email, callbackURL: firstCallback });
    expect(await resend.json()).toEqual({ status: true });
    expect(verificationEmails).toHaveLength(2);
    const verified = await request(emailedVerificationUrl());
    expect(redirectLocation(verified).searchParams.get("redirect")).toBe(googleDestination);
    expect(sessionCookie(verified)).toBeDefined();
    expect(await fixture.db.select().from(organization)).toHaveLength(1);
    expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
  },
);

it("links a verified Google email to a matching password account after local verification", async () => {
  const email = "matching-google@example.test";
  const signup = await request("sign-up/email", { name: "Local user", email, password });
  const { user: local } = await signup.json();
  const denied = await completeGoogleSignIn(email, true);
  expect(redirectLocation(denied).searchParams.get("error")).toBe("account_not_linked");
  expect(sessionCookie(denied)).toBeUndefined();
  expect(await fixture.db.select().from(account)).toEqual([
    expect.objectContaining({ providerId: "credential", userId: local.id }),
  ]);
  expect(await provisioningJobs()).toEqual([]);

  await request(emailedVerificationUrl());
  const signedIn = await completeGoogleSignIn(email, true);
  expect(redirectLocation(signedIn).href).toBe(`${origin}${googleDestination}`);
  expect(
    await (await request("get-session", undefined, sessionCookie(signedIn))).json(),
  ).toMatchObject({ user: { id: local.id, emailVerified: true } });
  expect(await fixture.db.select().from(account)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ providerId: "credential", userId: local.id }),
      expect.objectContaining({ providerId: "google", userId: local.id }),
    ]),
  );
  expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
});

it("creates the password account at signup and provisions one workspace after verification", async () => {
  const email = "signup@example.test";
  const callbackURL = "/device?user_code=ABCD-EFGH";
  const signup = await request("sign-up/email", { name: "Owner", email, password, callbackURL });
  expect(signup.status).toBe(200);
  expect(await signup.json()).toMatchObject({ token: null });
  expect(sessionCookie(signup)).toBeUndefined();
  expect(await fixture.db.select().from(user)).toEqual([
    expect.objectContaining({ email, emailVerified: false }),
  ]);
  expect(await fixture.db.select().from(account)).toEqual([
    expect.objectContaining({ providerId: "credential" }),
  ]);
  expect(await fixture.db.select().from(session)).toEqual([]);
  expect(await fixture.db.select().from(organization)).toEqual([]);
  expect(await fixture.db.select().from(member)).toEqual([]);
  expect(await fixture.db.select().from(organizationBilling)).toEqual([]);
  expect(await provisioningJobs()).toEqual([]);

  const duplicate = await request("sign-up/email", { name: "Again", email, password });
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toMatchObject({ token: null });
  expect(sessionCookie(duplicate)).toBeUndefined();
  expect(verificationEmails).toHaveLength(1);

  const verificationUrl = emailedVerificationUrl();
  const invalidUrl = new URL(verificationUrl);
  invalidUrl.searchParams.set("token", "invalid");
  const invalid = redirectLocation(await request(invalidUrl.href));
  expect(invalid.pathname).toBe("/auth/verify-email");
  expect(invalid.searchParams.get("error")).toBe("INVALID_TOKEN");
  expect(invalid.searchParams.get("redirect")).toBe(callbackURL);
  expect(await provisioningJobs()).toEqual([]);

  const verified = await request(verificationUrl);
  const verifiedRedirect = redirectLocation(verified);
  expect(verifiedRedirect.pathname).toBe("/auth/verify-email");
  expect(verifiedRedirect.searchParams.get("redirect")).toBe(callbackURL);
  const cookie = sessionCookie(verified);
  expect(cookie).toBeDefined();
  const [created] = await fixture.db.select().from(organization);
  expect(created).toMatchObject({ name: "Owner's projects" });
  expect(await (await request("get-session", undefined, cookie)).json()).toMatchObject({
    user: { emailVerified: true },
    session: { activeOrganizationId: created.id },
  });
  expect(await fixture.db.select().from(organizationBilling)).toEqual([
    expect.objectContaining({ orgId: created.id, plan: "hobby" }),
  ]);

  const repeated = await request(verificationUrl);
  expect(redirectLocation(repeated).pathname).toBe("/auth/verify-email");
  expect(sessionCookie(repeated)).toBeUndefined();
  const signedIn = await request("sign-in/email", { email, password });
  expect(signedIn.status).toBe(200);
  expect(
    await (await request("get-session", undefined, sessionCookie(signedIn))).json(),
  ).toMatchObject({ session: { activeOrganizationId: created.id } });
  expect(await fixture.db.select().from(organization)).toHaveLength(1);
  expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
});

it("expires Cloud signup and resend verification links after fifteen minutes", async () => {
  const email = "expired-signup@example.test";
  const callbackURL = "/device?user_code=ABCD-EFGH";
  const verificationExpiry = (link: string) => {
    const payload = new URL(link).searchParams.get("token")?.split(".")[1];
    if (!payload) throw new Error("Missing verification token payload");
    const { exp, iat } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      exp: number;
      iat: number;
    };
    expect(exp - iat).toBe(15 * 60);
    return exp;
  };
  vi.setSystemTime(Date.now());
  try {
    const signup = await request("sign-up/email", {
      name: "Pending",
      email,
      password,
      callbackURL,
    });
    expect(signup.status).toBe(200);
    const signupLink = emailedVerificationUrl();
    vi.setSystemTime(verificationExpiry(signupLink) * 1_000);
    const expired = await request(signupLink);
    const expiredRedirect = redirectLocation(expired);
    expect(expiredRedirect.pathname).toBe("/auth/verify-email");
    expect(expiredRedirect.searchParams.get("error")).toBe("TOKEN_EXPIRED");
    expect(expiredRedirect.searchParams.get("redirect")).toBe(callbackURL);
    expect(sessionCookie(expired)).toBeUndefined();
    expect(await fixture.db.select().from(user)).toEqual([
      expect.objectContaining({ email, emailVerified: false }),
    ]);
    expect(await fixture.db.select().from(organization)).toEqual([]);
    expect(await provisioningJobs()).toEqual([]);

    const resent = await request("send-verification-email", { email, callbackURL });
    expect(resent.status).toBe(200);
    expect(verificationEmails).toHaveLength(2);
    const resendLink = emailedVerificationUrl();
    vi.setSystemTime((verificationExpiry(resendLink) - 1) * 1_000);
    const verified = await request(resendLink);
    expect(redirectLocation(verified).searchParams.get("redirect")).toBe(callbackURL);
    expect(sessionCookie(verified)).toBeDefined();
    expect(await fixture.db.select().from(organization)).toHaveLength(1);
    expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
  } finally {
    vi.useRealTimers();
  }
});

it("allows resending immediately after signup and enforces Better Auth's HTTP limit", async () => {
  // Better Auth disables its production limiter in the test environment.
  (await auth.$context).rateLimit.enabled = true;
  const email = "resend@example.test";
  const signup = await request("sign-up/email", { name: "Pending", email, password });
  expect(signup.status).toBe(200);
  expect(verificationEmails).toHaveLength(1);

  const resend = () => request("send-verification-email", { email });
  for (let i = 0; i < 3; i++) expect((await resend()).status).toBe(200);
  expect(verificationEmails).toHaveLength(4);
  expect((await resend()).status).toBe(429);
  expect(verificationEmails).toHaveLength(4);
});

it("requires a legacy account to verify at next sign-in and preserves its workspace membership", async () => {
  const email = "existing@example.test";
  const signup = await request(
    "sign-up/email",
    { name: "Member", email, password },
    undefined,
    createAuth(true),
  );
  expect(signup.status).toBe(200);
  const { user: existingUser } = await signup.json();
  const createdAt = new Date();
  await fixture.db.insert(organization).values({
    id: "existing-org",
    name: "Existing workspace",
    slug: "existing-workspace",
    createdAt,
  });
  await fixture.db.insert(member).values({
    id: "existing-membership",
    organizationId: "existing-org",
    userId: existingUser.id,
    role: "admin",
    createdAt,
  });
  const login = await request("sign-in/email", { email, password });
  expect(login.status).toBe(403);
  expect(await login.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  expect(sessionCookie(login)).toBeUndefined();
  expect(await fixture.db.select().from(session)).toHaveLength(1);
  const callbackURL = "/mcp/consent?client_id=client&scope=openid";
  const resent = await request("send-verification-email", { email, callbackURL });
  expect(resent.status).toBe(200);
  expect(verificationEmails).toHaveLength(2);
  const verified = await request(emailedVerificationUrl());
  expect(redirectLocation(verified).searchParams.get("redirect")).toBe(callbackURL);
  expect(
    await (await request("get-session", undefined, sessionCookie(verified))).json(),
  ).toMatchObject({
    user: { id: existingUser.id, emailVerified: true },
    session: { activeOrganizationId: "existing-org" },
  });
  expect(await fixture.db.select().from(member)).toEqual([
    expect.objectContaining({ id: "existing-membership", role: "admin" }),
  ]);
  expect(await fixture.db.select().from(organization)).toHaveLength(1);
  expect(await provisioningJobs()).toEqual([]);
});

it("limits Cloud sessions to verification and recovery until their email is verified", async () => {
  const legacy = createAuth(true);
  const email = "legacy-private-access@example.test";
  const signup = await request(
    "sign-up/email",
    { name: "Member", email, password },
    undefined,
    legacy,
  );
  const cookie = sessionCookie(signup);
  const { user: existingUser, token } = await signup.json();
  const bearer = new Headers({ authorization: `Bearer ${token}` });

  expect((await request("organization/list", undefined, cookie, legacy)).status).toBe(200);
  for (const [path, body, credentials] of [
    ["organization/list", undefined, cookie],
    ["list-sessions", undefined, bearer],
    ["update-user", { name: "Changed" }, bearer],
  ] as const) {
    const denied = await request(path, body, credentials);
    expect(denied.status, path).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  }
  await expect(
    auth.api.updateUser({
      request: new Request(`${origin}/api/auth/update-user`, {
        method: "POST",
        headers: { cookie: cookie! },
      }),
      asResponse: false,
      body: { name: "Changed" },
    }),
  ).rejects.toMatchObject({ statusCode: 403, body: { code: "EMAIL_NOT_VERIFIED" } });
  expect(await fixture.db.select().from(user)).toEqual([
    expect.objectContaining({ id: existingUser.id, name: "Member", emailVerified: false }),
  ]);
  expect(await (await request("get-session", undefined, cookie)).json()).toMatchObject({
    user: { id: existingUser.id, emailVerified: false },
  });

  const resend = await request("send-verification-email", { email }, cookie);
  expect(resend.status).toBe(200);
  const verified = await request(emailedVerificationUrl(), undefined, cookie);
  expect(redirectLocation(verified).pathname).toBe("/auth/verify-email");
  const allowed = await request("organization/list", undefined, cookie);
  expect(allowed.status).toBe(200);
  expect(await allowed.json()).toEqual([expect.objectContaining({ name: "Member's projects" })]);
});

it("keeps password resets and sign-out available to unverified Cloud sessions", async () => {
  const email = "legacy-recovery@example.test";
  const signup = await request(
    "sign-up/email",
    { name: "Member", email, password },
    undefined,
    createAuth(true),
  );
  const cookie = sessionCookie(signup);
  expect(cookie).toBeDefined();

  const requested = await request(
    "request-password-reset",
    { email, redirectTo: `${origin}/auth/reset-password` },
    cookie,
  );
  expect(requested.status).toBe(200);
  expect(recoveryEmails).toHaveLength(1);
  const reset = await request(recoveryEmails[0], undefined, cookie);
  const form = redirectLocation(reset);
  expect(form.pathname).toBe("/auth/reset-password");
  expect(
    (
      await request(
        "reset-password",
        { token: form.searchParams.get("token"), newPassword: "updated-test-password" },
        cookie,
      )
    ).status,
  ).toBe(200);
  expect(await (await request("get-session", undefined, cookie)).json()).toBeNull();

  const signedIn = await request(
    "sign-in/email",
    { email, password: "updated-test-password" },
    undefined,
    createAuth(true),
  );
  const recoveredCookie = sessionCookie(signedIn);
  expect(recoveredCookie).toBeDefined();
  expect((await request("sign-out", {}, recoveredCookie)).status).toBe(200);
  expect(await (await request("get-session", undefined, recoveredCookie)).json()).toBeNull();
  expect(await fixture.db.select().from(user)).toEqual([
    expect.objectContaining({ email, emailVerified: false }),
  ]);
});

it("checks persisted email verification after taking the organization owner's lifecycle lock", async () => {
  const signup = await request(
    "sign-up/email",
    {
      name: "Owner",
      email: "legacy-owner@example.test",
      password,
    },
    undefined,
    createAuth(true),
  );
  const { user: owner } = await signup.json();
  const body = { name: "New workspace", slug: "new-workspace" };
  const browser = await request("organization/create", body, sessionCookie(signup));
  expect(browser.status).toBe(403);

  await fixture.db.update(user).set({ emailVerified: true }).where(eq(user.id, owner.id));
  vi.mocked(lockUserLifecycle).mockImplementationOnce(async (ownerId) => {
    expect(ownerId).toBe(owner.id);
    await fixture.db.update(user).set({ emailVerified: false }).where(eq(user.id, owner.id));
  });
  await expect(
    auth.api.createOrganization({ body: { ...body, userId: owner.id } }),
  ).rejects.toMatchObject({ statusCode: 403, body: { code: "EMAIL_NOT_VERIFIED" } });
  expect(await fixture.db.select().from(organization)).toEqual([]);
  expect(await fixture.db.select().from(member)).toEqual([]);
  expect(await fixture.db.select().from(organizationBilling)).toEqual([]);
  expect(await provisioningJobs()).toEqual([]);
});

it("keeps device approvals and legacy approved codes waiting for Cloud email verification", async () => {
  const legacy = createAuth(true);
  const clientId = "everr-cli";
  const startDevice = async () => {
    const response = await request("device/code", { client_id: clientId });
    expect(response.status).toBe(200);
    return (await response.json()) as { user_code: string; device_code: string };
  };
  const pending = await startDevice();
  const approvedBeforeUpgrade = await startDevice();
  const callbackURL = `/device?${new URLSearchParams({ user_code: pending.user_code })}`;
  const signup = await request(
    "sign-up/email",
    { name: "Device user", email: "device-owner@example.test", password, callbackURL },
    undefined,
    legacy,
  );
  const cookie = sessionCookie(signup);
  expect(cookie).toBeDefined();
  const lookup = (userCode: string, application = auth) =>
    request(
      `device?${new URLSearchParams({ user_code: userCode })}`,
      undefined,
      cookie,
      application,
    );
  const denied = await lookup(pending.user_code);
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  expect((await lookup(approvedBeforeUpgrade.user_code, legacy)).status).toBe(200);
  const legacyApproval = await request(
    "device/approve",
    { userCode: approvedBeforeUpgrade.user_code },
    cookie,
    legacy,
  );
  expect(legacyApproval.status).toBe(200);

  const approval = await request("device/approve", { userCode: pending.user_code }, cookie);
  expect(approval.status).toBe(403);
  expect(await approval.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });

  const exchange = (code: string) =>
    request("device/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code,
      client_id: clientId,
    });
  const waiting = await exchange(approvedBeforeUpgrade.device_code);
  expect(waiting.status).toBe(400);
  expect(await waiting.json()).toMatchObject({ error: "authorization_pending" });
  expect(await fixture.db.select().from(session)).toHaveLength(1);
  expect(await fixture.db.select().from(deviceCode)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ deviceCode: pending.device_code, status: "pending", userId: null }),
      expect.objectContaining({
        deviceCode: approvedBeforeUpgrade.device_code,
        status: "approved",
      }),
    ]),
  );

  const verified = await request(emailedVerificationUrl(), undefined, cookie);
  expect(redirectLocation(verified).href).toBe(new URL(callbackURL, origin).href);
  expect((await lookup(pending.user_code)).status).toBe(200);
  const newApproval = await request("device/approve", { userCode: pending.user_code }, cookie);
  expect(newApproval.status).toBe(200);

  for (const { device_code } of [pending, approvedBeforeUpgrade]) {
    const issued = await exchange(device_code);
    expect(issued.status).toBe(200);
    const { access_token } = (await issued.json()) as { access_token: string };
    const [cliSession] = await fixture.db
      .select()
      .from(session)
      .where(eq(session.token, access_token));
    expect(cliSession.activeOrganizationId).toBeTruthy();
  }
  expect(await fixture.db.select().from(deviceCode)).toEqual([]);
  expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
});

it.each([true, false])(
  "defers workspace selection after explicit verification (reuse session: %s)",
  async (reuseSession) => {
    const email = "workspace-choice@example.test";
    const signup = await request(
      "sign-up/email",
      { name: "Owner", email, password },
      undefined,
      createAuth(true),
    );
    const { user: owner } = await signup.json();
    const cookie = sessionCookie(signup);
    expect(cookie).toBeDefined();
    const callbackURL = "/auth/verify-email?redirect=%2Flogs&createOrganization=true&callback=true";
    const resend = await request("send-verification-email", { email, callbackURL }, cookie);
    expect(resend.status).toBe(200);

    const verified = await request(
      emailedVerificationUrl(),
      undefined,
      reuseSession ? cookie : undefined,
    );
    expect(redirectLocation(verified).href).toBe(new URL(callbackURL, origin).href);
    expect(
      await (await request("get-session", undefined, sessionCookie(verified))).json(),
    ).toMatchObject({
      user: { id: owner.id, emailVerified: true },
      session: { activeOrganizationId: null },
    });
    expect(await fixture.db.select().from(organization)).toEqual([]);
    expect(await fixture.db.select().from(member)).toEqual([]);
    expect(await fixture.db.select().from(organizationBilling)).toEqual([]);
    expect(await provisioningJobs()).toEqual([]);

    const login = await request("sign-in/email", { email, password, callbackURL });
    expect(login.status).toBe(200);
    expect(await login.json()).toMatchObject({ redirect: true, url: callbackURL });
    expect(await fixture.db.select().from(organization)).toEqual([]);

    const created = await auth.api.createOrganization({
      body: { name: "Chosen workspace", slug: "chosen-workspace", userId: owner.id },
    });
    expect(created).toMatchObject({ name: "Chosen workspace" });
    expect(await fixture.db.select().from(organization)).toHaveLength(1);
    expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
  },
);

it("resumes automatic onboarding when verification reuses a legacy session", async () => {
  const email = "legacy-session@example.test";
  const returnTo = "/device?user_code=ABCD-EFGH";
  const signup = await request(
    "sign-up/email",
    { name: "Owner", email, password, callbackURL: returnTo },
    undefined,
    createAuth(true),
  );
  const cookie = sessionCookie(signup);
  expect(cookie).toBeDefined();
  const [before] = await fixture.db.select().from(session);
  const link = emailedVerificationUrl();
  const invalid = new URL(link);
  invalid.searchParams.set("token", "invalid");
  const rejected = await request(invalid.href, undefined, cookie);
  expect(redirectLocation(rejected).searchParams.get("error")).toBeTruthy();
  expect(await provisioningJobs()).toEqual([]);

  const verified = await request(link, undefined, cookie);
  expect(redirectLocation(verified).href).toBe(new URL(returnTo, origin).href);
  const [created] = await fixture.db.select().from(organization);
  expect(created).toMatchObject({ name: "Owner's projects" });
  expect(
    verified.headers
      .getSetCookie()
      .some((value) => value.startsWith(`${ORGANIZATION_CREATION_COOKIE}=`)),
  ).toBe(true);
  expect(await (await request("get-session", undefined, cookie)).json()).toMatchObject({
    user: { emailVerified: true },
    session: { id: before.id, activeOrganizationId: created.id },
  });
  expect(await fixture.db.select().from(session)).toHaveLength(1);
  expect(await fixture.db.select().from(member)).toHaveLength(1);
  expect(await fixture.db.select().from(organizationBilling)).toHaveLength(1);

  const replay = await request(link, undefined, cookie);
  expect(redirectLocation(replay).href).toBe(new URL(returnTo, origin).href);
  expect(
    replay.headers
      .getSetCookie()
      .some((value) => value.startsWith(`${ORGANIZATION_CREATION_COOKIE}=`)),
  ).toBe(false);
  expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
});

it("preserves a pending invitation through verification in a legacy session", async () => {
  const email = "legacy-invitee@example.test";
  const callbackURL = "/invite/invite";
  const legacy = createAuth(true);
  const ownerSignup = await request(
    "sign-up/email",
    { name: "Owner", email: "inviter@example.test", password },
    undefined,
    legacy,
  );
  const { user: inviter } = await ownerSignup.json();
  await fixture.db
    .insert(organization)
    .values({ id: "destination", name: "Destination", slug: "destination", createdAt: new Date() });
  await fixture.db.insert(member).values({
    id: "inviter-member",
    organizationId: "destination",
    userId: inviter.id,
    role: "owner",
    createdAt: new Date(),
  });
  await fixture.db.insert(invitation).values({
    id: "invite",
    organizationId: "destination",
    email,
    role: "member",
    inviterId: inviter.id,
    expiresAt: new Date(Date.now() + 60_000),
  });
  const signup = await request(
    "sign-up/email",
    { name: "Invitee", email, password, callbackURL },
    undefined,
    legacy,
  );
  const cookie = sessionCookie(signup);
  expect(cookie).toBeDefined();
  const verified = await request(emailedVerificationUrl(), undefined, cookie);
  expect(redirectLocation(verified).href).toBe(new URL(callbackURL, origin).href);
  expect(await (await request("get-session", undefined, cookie)).json()).toMatchObject({
    user: { emailVerified: true },
    session: { activeOrganizationId: null },
  });
  expect(await fixture.db.select().from(organization)).toHaveLength(1);
  expect(await provisioningJobs()).toEqual([]);

  const accepted = await request(
    "organization/accept-invitation",
    { invitationId: "invite" },
    cookie,
  );
  expect(accepted.status).toBe(200);
  expect(await fixture.db.select().from(member)).toContainEqual(
    expect.objectContaining({ organizationId: "destination", role: "member" }),
  );
  expect(await provisioningJobs()).toEqual([]);
});

it.each([false, true])(
  "resumes only the purchased workspace after verification (reused session: %s)",
  async (reuseSession) => {
    const email = "paid-owner@example.test";
    const callbackURL = "/organizations/checkout/success?checkout_id=paid&returnTo=%2Flogs";
    const signup = await request(
      "sign-up/email",
      { name: "Owner", email, password, callbackURL },
      undefined,
      createAuth(true),
    );
    const { user: owner } = await signup.json();
    const [intent] = await fixture.db
      .insert(proOrganizationCheckout)
      .values({
        orgId: "paid-org",
        ownerId: owner.id,
        organizationName: "Paid workspace",
        organizationSlug: "paid-workspace",
        checkoutId: "paid",
        polarCustomerId: "paid-customer",
      })
      .returning();
    const customer = { id: "paid-customer", externalId: intent.orgId, type: "team" };
    const subscription: Subscription = {
      id: "paid-subscription",
      customerId: customer.id,
      checkoutId: "paid",
      productId: polarProductIdForPlan("pro"),
      status: "active",
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      modifiedAt: null,
      createdAt: new Date(),
    };
    const checkout: Checkout = {
      id: "paid",
      customerId: customer.id,
      externalCustomerId: intent.orgId,
      status: "succeeded",
      expiresAt: new Date(Date.now() + 60_000),
      metadata: metadataFor(intent),
      successUrl: `${origin}${callbackURL}`,
      productId: subscription.productId,
      subscriptionId: subscription.id,
      url: "https://checkout.example.test/paid",
    };
    const polar: PolarGateway = {
      findCustomer: vi.fn(),
      getCustomer: vi.fn().mockResolvedValue(customer),
      createTeam: vi.fn(),
      members: vi.fn().mockResolvedValue([
        {
          id: "polar-owner",
          customerId: customer.id,
          externalId: owner.id,
          email,
          name: "Owner",
          role: "owner",
        },
      ]),
      createMember: vi.fn(),
      updateMember: vi.fn(),
      deleteMember: vi.fn(),
      portal: vi.fn(),
      checkout: vi.fn().mockResolvedValue(checkout),
      checkouts: vi.fn(),
      createCheckout: vi.fn(),
      updateCheckoutSuccessUrl: vi.fn(),
      subscription: vi.fn().mockResolvedValue(subscription),
      checkoutSubscription: vi.fn().mockResolvedValue(subscription),
      revokeSubscription: vi.fn(),
    };
    const billing = createBillingModule({
      db: fixture.db as unknown as Database,
      polar,
      lock: (_key, run) => run(),
      appUrl: origin,
      events: { async publish() {} },
    });
    const complete = () =>
      billing.completeNewOrganizationCheckout(checkout.id, owner.id, auth.api.createOrganization);
    const deliverSubscription = () =>
      billing.syncSubscription(
        { data: { ...subscription, customer, metadata: checkout.metadata } },
        auth.api.createOrganization,
      );
    await expect(deliverSubscription()).rejects.toMatchObject({
      statusCode: 403,
      body: { code: "EMAIL_NOT_VERIFIED" },
    });
    expect(await fixture.db.select().from(organization)).toEqual([]);
    expect(await provisioningJobs()).toEqual([]);

    const cookie = reuseSession ? sessionCookie(signup) : undefined;
    const verified = await request(emailedVerificationUrl(), undefined, cookie);
    expect(redirectLocation(verified).href).toBe(checkout.successUrl);
    expect(
      await (await request("get-session", undefined, sessionCookie(verified))).json(),
    ).toMatchObject({
      user: { id: owner.id, emailVerified: true },
      session: { activeOrganizationId: null },
    });
    expect(await fixture.db.select().from(organization)).toEqual([]);
    expect(await provisioningJobs()).toEqual([]);

    const expected = {
      status: "completed",
      organization: { id: intent.orgId, name: intent.organizationName },
    };
    await expect(complete()).resolves.toEqual(expected);
    await deliverSubscription();
    await expect(complete()).resolves.toEqual(expected);
    expect(await fixture.db.select().from(organization)).toEqual([
      expect.objectContaining({ id: intent.orgId }),
    ]);
    expect(polar.createTeam).not.toHaveBeenCalled();
    expect(polar.createCheckout).not.toHaveBeenCalled();
    expect(await fixture.db.select().from(member)).toEqual([
      expect.objectContaining({ organizationId: intent.orgId, userId: owner.id, role: "owner" }),
    ]);
    expect(await fixture.db.select().from(organizationBilling)).toEqual([
      { orgId: intent.orgId, plan: "pro", polarCustomerId: customer.id },
    ]);
    expect(await provisioningJobs()).toEqual([PROVISION_ORGANIZATION_TASK]);
  },
);
