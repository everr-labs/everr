import { betterAuth } from "better-auth";
import { type MemoryDB, memoryAdapter } from "better-auth/adapters/memory";
import { deviceAuthorization, organization } from "better-auth/plugins";
import { describe, expect, it } from "vite-plus/test";
import {
  CLI_ACCOUNT_APPROVAL_HEADER,
  CLI_ACCOUNT_APPROVAL_VALUE,
  CLI_EXPECTED_USER_HEADER,
} from "#app/lib/cli-device-client.ts";
import {
  cliDeviceApprovalAdapter,
  cliDeviceApprovalPlugin,
  createCliAccountSession,
  isCliDeviceClient,
  isCliAccountSession,
  runWithDeviceApprovalContext,
} from "#app/lib/cli-device-organization.ts";

const BASE_URL = "http://localhost:3000";
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const LEGACY_CLIENT_ID = "everr-desktop";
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
    database: cliDeviceApprovalAdapter(memoryAdapter(db), secret),
    plugins: [
      deviceAuthorization({ validateClient: isCliDeviceClient }),
      organization(),
      cliDeviceApprovalPlugin(),
    ],
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => {
            if (context?.path === "/device/token") return createCliAccountSession(session);
            return { data: { activeOrganizationId: null } };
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

  async function signUp(email = "cli-user@example.com") {
    const signUp = await auth.api.signUpEmail({
      body: { email, password: "password-1234", name: "CLI User" },
      returnHeaders: true,
    });
    const sessionCookie = signUp.headers.get("set-cookie")?.split(";")[0];
    if (!sessionCookie) throw new Error("sign-up did not set a session cookie");
    return new Headers({
      cookie: sessionCookie,
      origin: BASE_URL,
      [CLI_EXPECTED_USER_HEADER]: signUp.response.user.id,
    });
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

  return { auth, oldAuth, db, decide, redeem, requestCode, reviewCode, signUp };
}

describe("CLI account device authorization", () => {
  it("rejects a stale page before another account can claim, approve or deny a code", async () => {
    const { auth, decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
    const displayed = await signUp();
    const current = await signUp("second@example.com");
    const stale = new Headers(current);
    const displayedUserId = displayed.get(CLI_EXPECTED_USER_HEADER);
    if (!displayedUserId) throw new Error("Missing displayed account");
    stale.set(CLI_EXPECTED_USER_HEADER, displayedUserId);

    const code = await requestCode(ACCOUNT_CLIENT_ID);
    const claim = await auth.handler(
      new Request(`${BASE_URL}/api/auth/device?user_code=${code.user_code}`, { headers: stale }),
    );
    expect(claim.status).toBe(412);
    expect(await claim.json()).toMatchObject({
      error_description: expect.stringContaining("Reload"),
    });

    // The failed verification must leave the code available for the displayed account.
    await reviewCode(code.user_code, displayed);
    expect((await decide("approve", code.user_code, displayed, { account: true })).ok).toBe(true);
    expect(isCliAccountSession((await redeem(ACCOUNT_CLIENT_ID, code.device_code)).token)).toBe(
      true,
    );

    // This code belongs to the cookie's account, so Better Auth's ownership
    // check alone would allow either decision from the stale page.
    const otherCode = await requestCode(ACCOUNT_CLIENT_ID);
    await reviewCode(otherCode.user_code, current);
    expect((await decide("approve", otherCode.user_code, stale, { account: true })).status).toBe(
      412,
    );
    expect((await decide("deny", otherCode.user_code, stale)).status).toBe(412);
    expect((await decide("deny", otherCode.user_code, current)).ok).toBe(true);
  });

  it("requires the displayed account even when the browser session owns the code", async () => {
    const { auth, decide, requestCode, reviewCode, signUp } = makeTestAuth();
    const headers = await signUp();
    const code = await requestCode(ACCOUNT_CLIENT_ID);
    const missing = new Headers(headers);
    missing.delete(CLI_EXPECTED_USER_HEADER);
    await expect(
      auth.api.deviceVerify({ query: { user_code: code.user_code }, headers: missing }),
    ).rejects.toMatchObject({ status: "PRECONDITION_FAILED" });
    await reviewCode(code.user_code, headers);
    expect((await decide("approve", code.user_code, missing, { account: true })).status).toBe(412);
  });

  it("rejects older clients, including device codes issued before the upgrade", async () => {
    const { oldAuth, decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
    await expect(requestCode(LEGACY_CLIENT_ID)).rejects.toMatchObject({
      body: { error: "invalid_client" },
    });

    const headers = await signUp();
    const code = await oldAuth.api.deviceCode({ body: { client_id: LEGACY_CLIENT_ID } });
    await reviewCode(code.user_code, headers);
    const response = await decide("approve", code.user_code, headers, { account: true });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_client" });
    await expect(redeem(LEGACY_CLIENT_ID, code.device_code)).rejects.toMatchObject({
      body: { error: "invalid_grant" },
    });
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

  it("requires explicit account consent before approving a code", async () => {
    const { decide, requestCode, reviewCode, signUp } = makeTestAuth();
    const headers = await signUp();
    const code = await requestCode(ACCOUNT_CLIENT_ID);
    await reviewCode(code.user_code, headers);
    expect((await decide("approve", code.user_code, headers)).status).toBe(412);
    expect((await decide("deny", code.user_code, headers)).ok).toBe(true);
  });

  it.each(["openid", "everr:org:123", "everr:account:client-supplied"])(
    "rejects approval without account consent from an older server (scope %s)",
    async (scope) => {
      const { db, decide, redeem, requestCode, reviewCode, signUp } = makeTestAuth();
      const headers = await signUp();
      const code = await requestCode(ACCOUNT_CLIENT_ID, scope);
      await reviewCode(code.user_code, headers);
      expect((await decide("approve", code.user_code, headers, { oldServer: true })).ok).toBe(true);
      // A stale link must not upgrade a code that was already approved.
      expect((await decide("approve", code.user_code, headers, { account: true })).ok).toBe(false);

      await expect(redeem(ACCOUNT_CLIENT_ID, code.device_code)).rejects.toMatchObject({
        body: { error: "invalid_grant" },
      });
      expect(db.session).toHaveLength(1);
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
    await expect(redeem(ACCOUNT_CLIENT_ID, code.device_code)).rejects.toMatchObject({
      body: { error: "invalid_grant" },
    });
  });
});
