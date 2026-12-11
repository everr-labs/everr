import { betterAuth } from "better-auth";
import { type MemoryDB, memoryAdapter } from "better-auth/adapters/memory";
import { deviceAuthorization, organization } from "better-auth/plugins";
import { describe, expect, it } from "vite-plus/test";
import {
  CLI_ACCOUNT_APPROVAL_HEADER,
  CLI_ACCOUNT_APPROVAL_VALUE,
} from "#app/lib/cli-device-client.ts";
import {
  cliAccountSessionToken,
  cliDeviceOrganizationAdapter,
  cliDeviceOrganizationPlugin,
  getCapturedDeviceApproval,
  isCliAccountSession,
  runWithDeviceApprovalContext,
} from "#app/lib/cli-device-organization.ts";

const BASE_URL = "http://localhost:3000";
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const LEGACY_CLIENT_ID = "everr-cli";
const ACCOUNT_CLIENT_ID = "everr-cli-v2";

function makeTestAuth() {
  const db: MemoryDB = {
    user: [],
    session: [],
    account: [],
    verification: [],
    organization: [],
    member: [],
    invitation: [],
    deviceCode: [],
  };
  const secret = "cli-device-organization-test-secret";
  const config = {
    baseURL: BASE_URL,
    secret,
    emailAndPassword: { enabled: true },
  };
  const auth = betterAuth({
    ...config,
    database: cliDeviceOrganizationAdapter(memoryAdapter(db), secret),
    plugins: [deviceAuthorization(), organization(), cliDeviceOrganizationPlugin()],
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => {
            const approval =
              context?.path === "/device/token" ? getCapturedDeviceApproval() : undefined;
            if (approval?.account)
              return {
                data: { token: cliAccountSessionToken(session.token), activeOrganizationId: null },
              };
            return { data: { activeOrganizationId: approval?.organizationId ?? null } };
          },
        },
      },
    },
  });
  const oldAuth = betterAuth({
    ...config,
    database: memoryAdapter(db),
    plugins: [deviceAuthorization(), organization()],
  });

  async function signUp() {
    const signUp = await auth.api.signUpEmail({
      body: { email: "cli-user@example.com", password: "password-1234", name: "CLI User" },
      returnHeaders: true,
    });
    const sessionCookie = signUp.headers.get("set-cookie")?.split(";")[0];
    if (!sessionCookie) throw new Error("sign-up did not set a session cookie");
    return new Headers({ cookie: sessionCookie, origin: BASE_URL });
  }

  async function requestCode(clientId: string, scope = "openid") {
    return auth.api.deviceCode({ body: { client_id: clientId, scope } });
  }

  async function reviewCode(userCode: string, headers: Headers) {
    await auth.api.deviceVerify({ query: { user_code: userCode }, headers });
  }

  async function decide(
    action: "approve" | "deny",
    userCode: string,
    headers: Headers,
    options: { account?: boolean; oldServer?: boolean } = {},
  ) {
    const request = new Request(`${BASE_URL}/api/auth/device/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ userCode }),
    });
    request.headers.set("content-type", "application/json");
    if (options.account)
      request.headers.set(CLI_ACCOUNT_APPROVAL_HEADER, CLI_ACCOUNT_APPROVAL_VALUE);
    if (options.oldServer) return oldAuth.handler(request);
    return runWithDeviceApprovalContext(() => auth.handler(request));
  }

  async function redeem(clientId: string, deviceCode: string) {
    const token = await runWithDeviceApprovalContext(() =>
      auth.api.deviceToken({
        body: { grant_type: DEVICE_GRANT_TYPE, device_code: deviceCode, client_id: clientId },
      }),
    );
    const session = db.session.find((session) => session.token === token.access_token);
    if (!session) throw new Error("device token exchange did not create a session");
    return {
      token: token.access_token,
      scope: token.scope,
      activeOrganizationId: session.activeOrganizationId,
    };
  }

  return { auth, decide, redeem, requestCode, reviewCode, signUp };
}

describe("cli device organization (device flow integration)", () => {
  it("binds legacy approval to the browser's organization at approval time", async () => {
    const { auth, decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
    const headers = await signUp();
    const orgA = await auth.api.createOrganization({
      body: { name: "Org A", slug: "org-a" },
      headers,
    });
    const orgB = await auth.api.createOrganization({
      body: { name: "Org B", slug: "org-b" },
      headers,
    });
    if (!orgA || !orgB) throw new Error("failed to create test organizations");

    await auth.api.setActiveOrganization({ body: { organizationId: orgA.id }, headers });
    const code = await requestCode(LEGACY_CLIENT_ID);
    await reviewCode(code.user_code, headers);
    expect((await decide("approve", code.user_code, headers, { account: true })).ok).toBe(true);
    await auth.api.setActiveOrganization({ body: { organizationId: orgB.id }, headers });

    const session = await redeem(LEGACY_CLIENT_ID, code.device_code);
    expect(session.activeOrganizationId).toBe(orgA.id);
    expect(isCliAccountSession(session.token)).toBe(false);
  });

  it("issues an account session without changing the browser organization", async () => {
    const { auth, decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
    const headers = await signUp();
    const org = await auth.api.createOrganization({
      body: { name: "Browser org", slug: "browser-org" },
      headers,
    });
    if (!org) throw new Error("failed to create test organization");

    const code = await requestCode(ACCOUNT_CLIENT_ID);
    await reviewCode(code.user_code, headers);
    expect((await decide("approve", code.user_code, headers, { account: true })).ok).toBe(true);

    const session = await redeem(ACCOUNT_CLIENT_ID, code.device_code);
    expect(session.activeOrganizationId).toBeNull();
    expect(isCliAccountSession(session.token)).toBe(true);
    const browserSession = await auth.api.getSession({ headers });
    expect(browserSession?.session.activeOrganizationId).toBe(org.id);
    expect(isCliAccountSession(browserSession?.session.token ?? "")).toBe(false);
    await expect(redeem(ACCOUNT_CLIENT_ID, code.device_code)).rejects.toMatchObject({
      body: { error: "invalid_grant" },
    });
  });

  it("issues an account session even without any organization membership", async () => {
    const { decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
    const headers = await signUp();
    const code = await requestCode(ACCOUNT_CLIENT_ID);
    await reviewCode(code.user_code, headers);
    expect((await decide("approve", code.user_code, headers, { account: true })).ok).toBe(true);

    const session = await redeem(ACCOUNT_CLIENT_ID, code.device_code);
    expect(isCliAccountSession(session.token)).toBe(true);
    expect(session.activeOrganizationId).toBeNull();
  });

  it.each([{ oldServer: false }, { oldServer: true }])(
    "keeps approval from an older UI or server legacy ($oldServer)",
    async ({ oldServer }) => {
      const { decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
      const headers = await signUp();
      const code = await requestCode(ACCOUNT_CLIENT_ID, "everr:account:client-supplied");
      await reviewCode(code.user_code, headers);
      expect((await decide("approve", code.user_code, headers, { oldServer })).ok).toBe(true);
      // A stale link must not upgrade a code that was already approved.
      expect((await decide("approve", code.user_code, headers, { account: true })).ok).toBe(false);

      const session = await redeem(ACCOUNT_CLIENT_ID, code.device_code);
      expect(isCliAccountSession(session.token)).toBe(false);
    },
  );

  it("does not issue an account session for a denied code", async () => {
    const { decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
    const headers = await signUp();
    const code = await requestCode(ACCOUNT_CLIENT_ID);
    await reviewCode(code.user_code, headers);
    expect((await decide("deny", code.user_code, headers)).ok).toBe(true);
    await expect(redeem(ACCOUNT_CLIENT_ID, code.device_code)).rejects.toMatchObject({
      body: { error: "access_denied" },
    });
  });

  it("does not accept an account approval copied from a different device code", async () => {
    const { decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
    const headers = await signUp();
    const approvedCode = await requestCode(ACCOUNT_CLIENT_ID);
    await reviewCode(approvedCode.user_code, headers);
    expect((await decide("approve", approvedCode.user_code, headers, { account: true })).ok).toBe(
      true,
    );
    const approvedSession = await redeem(ACCOUNT_CLIENT_ID, approvedCode.device_code);
    expect(isCliAccountSession(approvedSession.token)).toBe(true);

    const code = await requestCode(ACCOUNT_CLIENT_ID, approvedSession.scope);
    await reviewCode(code.user_code, headers);
    expect((await decide("approve", code.user_code, headers, { oldServer: true })).ok).toBe(true);
    const session = await redeem(ACCOUNT_CLIENT_ID, code.device_code);
    expect(isCliAccountSession(session.token)).toBe(false);
  });
});
