import { eq } from "drizzle-orm";
import { expect, it, vi, onTestFinished } from "vite-plus/test";
import { createInstallationIdentity } from "#app/app/identity.ts";
import { setupWorkspace } from "#app/app/installation.server.ts";
import type { Database } from "#app/db/database.ts";
import { member, organization } from "#app/db/schema/index.ts";
import {
  DEFAULT_MCP_REDIRECT_ALLOWLIST,
  parseRedirectAllowlist,
} from "#app/identity/mcp-redirects.ts";
import { createApplicationAuth } from "#app/identity/module.ts";
import { getRouteHandler } from "#app/routes/api/cli/-test-utils.ts";
import { createTestDatabase } from "#app/server/alerting/testing/pglite-database.ts";

const baseURL = "http://localhost:3000";

async function setupDevice() {
  const fixture = await createTestDatabase();
  onTestFinished(() => fixture.close());
  const database = fixture.db as unknown as Database;
  const identity = createInstallationIdentity(database, {
    withIdentityRequest: (run) => run(),
    lockWorkspaceMembership: async () => {},
  });
  const auth = createApplicationAuth(identity, {
    database,
    events: { async publish() {} },
    baseURL,
    secret: "standalone-cli-device-integration-test-secret",
    mcpRedirectAllowlist: parseRedirectAllowlist(DEFAULT_MCP_REDIRECT_ALLOWLIST),
    email: {
      enabled: false,
      sendInvitation() {},
      sendPasswordReset() {},
      sendVerification() {},
    },
    canInviteMembers: async () => true,
  });
  const credentials = { email: "owner@example.test", password: "example-password" };
  const { organizationId } = await setupWorkspace(
    { ...credentials, workspaceName: "Operations", name: "Owner" },
    database,
  );
  const login = await auth.api.signInEmail({ body: credentials, returnHeaders: true });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Missing browser session");
  const browserHeaders = { cookie, "x-everr-device-expected-user": login.response.user.id };

  // Use the HTTP entry point so approval, token issuance and API authorization
  // exercise the same adapter and session hooks as a deployed installation.
  async function device(path: string, body?: object, headers?: Record<string, string>) {
    const response = await auth.handler(
      new Request(`${baseURL}/api/auth/device${path}`, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", origin: baseURL, ...headers },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
  }
  async function approve(clientId: string) {
    const code = await device("/code", { client_id: clientId, scope: "openid" });
    await device(`?user_code=${code.user_code}`, undefined, browserHeaders);
    await device(
      "/approve",
      { userCode: code.user_code },
      { ...browserHeaders, "x-everr-device-approval": "account" },
    );
    return async () => {
      const token = await device("/token", {
        client_id: clientId,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
      });
      return { authorization: `Bearer ${token.access_token}` };
    };
  }
  return { auth, database, organizationId, approve, userId: login.response.user.id };
}

it("authorizes a standalone device once and checks workspace access on each request", async () => {
  const { auth, database, organizationId, approve } = await setupDevice();
  vi.doMock("#app/db/client.ts", () => ({ db: database }));
  vi.doMock("#app/identity/server.ts", () => ({ auth }));
  const redeem = await approve("everr-cli-v2");
  const headers = await redeem();
  const { Route: accountRoute } = await import("#app/routes/api/cli/account.ts");
  const { Route: statusRoute } = await import("#app/routes/api/cli/orgs/$orgId/me.ts");
  const account = getRouteHandler<(args: { request: Request }) => Promise<Response>>(
    accountRoute,
    "GET",
  );
  const discover = async () => {
    const response = await account({
      request: new Request(`${baseURL}/api/cli/account`, { headers }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const status = getRouteHandler<
    (args: { request: Request; params: { orgId: string } }) => Promise<Response>
  >(statusRoute, "GET");
  const read = (orgId: string) =>
    status({
      request: new Request(`${baseURL}/api/cli/orgs/${orgId}/me`, { headers }),
      params: { orgId },
    });

  expect(await discover()).toMatchObject({
    legacyOrganizationId: null,
    organizations: [{ id: organizationId, name: "Operations" }],
  });
  const current = await read(organizationId);
  expect(current.status).toBe(200);
  await expect(current.json()).resolves.toMatchObject({ organizationId });
  expect((await read("other")).status).toBe(403);
  await database.delete(member).where(eq(member.organizationId, organizationId));
  expect(await discover()).toMatchObject({ organizations: [] });
  expect((await read(organizationId)).status).toBe(403);
}, 30_000);

it("never retargets a legacy approval when the membership changes before polling", async () => {
  const { auth, database, organizationId, approve, userId } = await setupDevice();
  const redeem = await approve("everr-desktop");
  await database.delete(member).where(eq(member.organizationId, organizationId));
  await database.insert(organization).values({
    id: "another",
    name: "Another",
    slug: "another",
    createdAt: new Date(),
  });
  await database.insert(member).values({
    id: "new-membership",
    organizationId: "another",
    userId,
    role: "member",
    createdAt: new Date(),
  });
  const headers = await redeem();
  const session = await auth.api.getSession({ headers: new Headers(headers) });
  expect(session?.session.activeOrganizationId).toBe(organizationId);

  for (const [path, body] of [
    ["organization/set-active", { organizationId: "another" }],
    ["device/approve", { userCode: "ABC123" }],
    ["get-session", undefined],
  ] as const) {
    const response = await auth.handler(
      new Request(`${baseURL}/api/auth/${path}`, {
        method: body ? "POST" : "GET",
        headers: { ...headers, "content-type": "application/json", origin: baseURL },
        body: JSON.stringify(body),
      }),
    );
    expect(response.status, path).toBe(403);
  }
}, 30_000);
