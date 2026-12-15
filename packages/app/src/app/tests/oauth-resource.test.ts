import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { createInstallationIdentity } from "#app/app/identity.ts";
import { createWorkspaceIdentityRequests } from "#app/app/request.ts";
import { buildEmailVerificationPath } from "#app/common/email-verification.ts";
import { getMcpVerificationRedirect } from "#app/common/mcp-consent.ts";
import type { Database } from "#app/db/database.ts";
import { account, member, organization, session, user } from "#app/db/schema/index.ts";
import {
  DEFAULT_MCP_REDIRECT_ALLOWLIST,
  parseRedirectAllowlist,
} from "#app/identity/mcp-redirects.ts";
import { createApplicationAuth } from "#app/identity/module.ts";
import { AUTH_BASE, AUTH_ISSUER, MCP_RESOURCE } from "#app/lib/mcp-resource.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "#app/server/alerting/testing/pglite-database.ts";

let fixture: TestDatabase;
let auth: ReturnType<typeof createApplicationAuth>;
let cloudAuth: ReturnType<typeof createApplicationAuth>;
let verificationLink: string | undefined;
const memberPassword = "mcp-password-123";
const loopbackCallback = "http://127.0.0.1:1234/callback";

vi.hoisted(() => vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000"));

beforeAll(async () => {
  fixture = await createTestDatabase();
  const database = fixture.db as unknown as Database;
  const requests = createWorkspaceIdentityRequests({
    connect: async () =>
      ({
        query: vi.fn().mockResolvedValue({ rows: [{ locked: true }] }),
        release: vi.fn(),
      }) as unknown as PoolClient,
  });
  const identity = createInstallationIdentity(database, requests);
  const dependencies: Parameters<typeof createApplicationAuth>[1] = {
    database,
    events: { async publish() {} },
    baseURL: "http://localhost:3000",
    secret: "oauth-resource-test-secret-long-enough",
    mcpRedirectAllowlist: parseRedirectAllowlist(DEFAULT_MCP_REDIRECT_ALLOWLIST),
    email: {
      enabled: true,
      sendInvitation() {},
      sendPasswordReset() {},
      sendVerification({ url }) {
        verificationLink = url;
      },
    },
    canInviteMembers: async () => true,
  };
  auth = createApplicationAuth(identity, dependencies);
  cloudAuth = createApplicationAuth({ ...identity, requireEmailVerification: true }, dependencies);

  const now = new Date();
  await fixture.db.insert(user).values([
    { id: "member", name: "Member", email: "member@example.test", emailVerified: true },
    { id: "pending-member", name: "Pending", email: "pending@example.test", emailVerified: false },
    { id: "legacy-member", name: "Legacy", email: "legacy@example.test", emailVerified: false },
  ]);
  await fixture.db.insert(account).values({
    id: "member-credential",
    accountId: "member",
    providerId: "credential",
    userId: "member",
    password: await (await auth.$context).password.hash(memberPassword),
    updatedAt: now,
  });
  await fixture.db.insert(organization).values({
    id: "org",
    name: "Workspace",
    slug: "workspace",
    createdAt: now,
  });
  await fixture.db.insert(member).values([
    {
      id: "member-membership",
      organizationId: "org",
      userId: "member",
      role: "member",
      createdAt: now,
    },
    {
      id: "pending-membership",
      organizationId: "org",
      userId: "pending-member",
      role: "member",
      createdAt: now,
    },
    {
      id: "legacy-membership",
      organizationId: "org",
      userId: "legacy-member",
      role: "member",
      createdAt: now,
    },
  ]);
  await fixture.db.insert(session).values(
    ["member", "legacy-member"].map((userId) => ({
      id: `${userId}-session`,
      userId,
      token: `${userId}-session-token`,
      activeOrganizationId: "org",
      expiresAt: new Date(now.getTime() + 60_000),
    })),
  );
}, 30_000);

afterAll(async () => fixture?.close());

async function registerClient(redirectUri: string, name?: string, application = auth) {
  const registered = await application.handler(
    new Request(`${AUTH_ISSUER}/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    }),
  );
  expect(registered.status, await registered.clone().text()).toBe(201);
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  return clientId;
}

function requestToken(application: typeof auth, grant: Record<string, string>) {
  return application.handler(
    new Request(`${AUTH_ISSUER}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(grant),
    }),
  );
}

it("requires a legacy Cloud session to verify its email before authorizing an MCP client", async () => {
  const clientId = await registerClient(loopbackCallback, undefined, cloudAuth);
  const verifier = "a".repeat(64);
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: loopbackCallback,
    response_type: "code",
    scope: "offline_access observability:read",
    resource: MCP_RESOURCE,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "legacy-client-state",
  });
  const legacySession = { authorization: "Bearer legacy-member-session-token" };
  async function authorize(application: typeof auth) {
    const response = await application.handler(
      new Request(`${AUTH_ISSUER}/oauth2/authorize?${query}`, { headers: legacySession }),
    );
    expect(response.status, await response.clone().text()).toBe(302);
    return new URL(response.headers.get("location")!, AUTH_BASE);
  }
  async function approve(application: typeof auth, page: URL) {
    const headers = new Headers({
      ...legacySession,
      origin: AUTH_BASE,
      accept: "application/json",
    });
    return application.api.oauth2Consent({
      headers,
      request: new Request(`${AUTH_ISSUER}/oauth2/consent`, { method: "POST", headers }),
      asResponse: false,
      body: { accept: true, oauth_query: page.search.slice(1) },
    });
  }
  function authorizationCode(url: URL) {
    const code = url.searchParams.get("code");
    if (!code) throw new Error(`Missing authorization code in redirect to ${url.pathname}`);
    return {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: loopbackCallback,
      code_verifier: verifier,
      resource: MCP_RESOURCE,
    };
  }

  const consentPage = await authorize(auth);
  expect(consentPage.pathname).toBe("/mcp/consent");
  const deniedHttpConsent = await cloudAuth.handler(
    new Request(`${AUTH_ISSUER}/oauth2/consent`, {
      method: "POST",
      headers: { ...legacySession, origin: AUTH_BASE, "content-type": "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: consentPage.search.slice(1) }),
    }),
  );
  expect(deniedHttpConsent.status).toBe(403);
  expect(await deniedHttpConsent.json()).toMatchObject({
    code: "EMAIL_NOT_VERIFIED",
    error: "access_denied",
  });
  await expect(approve(cloudAuth, consentPage)).rejects.toMatchObject({
    statusCode: 403,
    body: { error: "access_denied" },
  });

  const consent = await approve(auth, consentPage);
  const issued = await requestToken(auth, authorizationCode(new URL(consent.url!)));
  expect(issued.status, await issued.clone().text()).toBe(200);
  const { refresh_token: refreshToken } = (await issued.json()) as { refresh_token: string };
  expect(refreshToken).toBeTruthy();
  const earlierCode = authorizationCode(await authorize(auth));

  const recovery = await authorize(cloudAuth);
  expect(recovery.origin).toBe(AUTH_BASE);
  expect(recovery.pathname).toBe("/mcp/consent");
  expect(recovery.searchParams.get("state")).toBe("legacy-client-state");
  expect(recovery.searchParams.has("code")).toBe(false);

  for (const grant of [
    earlierCode,
    { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken },
  ]) {
    const denied = await requestToken(cloudAuth, grant);
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ error: "invalid_grant" });
  }

  await fixture.db.update(user).set({ emailVerified: true }).where(eq(user.id, "legacy-member"));
  const verifiedConsent = await approve(cloudAuth, recovery);
  const verifiedTokens = await requestToken(
    cloudAuth,
    authorizationCode(new URL(verifiedConsent.url!)),
  );
  expect(verifiedTokens.status, await verifiedTokens.clone().text()).toBe(200);
  const verifiedBody = (await verifiedTokens.json()) as { refresh_token: string };
  expect(verifiedBody.refresh_token).toBeTruthy();
  const refreshed = await requestToken(cloudAuth, {
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: verifiedBody.refresh_token,
  });
  expect(refreshed.status, await refreshed.clone().text()).toBe(200);
}, 30_000);

it("discovers and authorizes an MCP client after email verification without a client-resource link", async () => {
  vi.doMock("#app/identity/server.ts", () => ({ auth }));
  const { Route: resourceRoute } =
    await import("#app/routes/[.]well-known/oauth-protected-resource.ts");
  const { Route: authorizationRoute } =
    await import("#app/routes/[.]well-known/oauth-authorization-server/api/auth.ts");

  type Handler = (args: { request: Request }) => Response | Promise<Response>;
  function getHandler(route: { options: unknown }): Handler {
    const options = route.options as { server: { handlers: { GET: Handler } } };
    return options.server.handlers.GET;
  }

  const resourceResponse = await getHandler(resourceRoute)({
    request: new Request(`${AUTH_BASE}/.well-known/oauth-protected-resource`),
  });
  expect(resourceResponse.status).toBe(200);
  const resourceMetadata = await resourceResponse.json();
  expect(resourceMetadata.resource).toBe(MCP_RESOURCE);
  expect(resourceMetadata.authorization_servers).toEqual([AUTH_ISSUER]);

  const issuer = new URL(resourceMetadata.authorization_servers[0]);
  const metadataURL = new URL(`/.well-known/oauth-authorization-server${issuer.pathname}`, issuer);
  expect(metadataURL.pathname).toBe("/.well-known/oauth-authorization-server/api/auth");
  const authorizationResponse = await getHandler(authorizationRoute)({
    request: new Request(metadataURL),
  });
  expect(authorizationResponse.status).toBe(200);
  const authorizationMetadata = await authorizationResponse.json();
  expect(authorizationMetadata.issuer).toBe(issuer.href);
  const clientId = await registerClient(loopbackCallback, "MCP client");
  const link = await fixture.client.query(
    "SELECT client_id FROM oauth_client_resource WHERE client_id = $1",
    [clientId],
  );
  expect(link.rows).toHaveLength(0);

  const verifier = "a".repeat(64);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: loopbackCallback,
    response_type: "code",
    scope: "openid offline_access observability:read",
    resource: "http://localhost:3000/mcp",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "client-state",
  });
  const signedIn = await auth.handler(
    new Request(`http://localhost:3000/api/auth/oauth2/authorize?${query}`, {
      headers: { authorization: "Bearer member-session-token", accept: "application/json" },
    }),
  );
  expect(signedIn.status, await signedIn.clone().text()).toBe(200);
  const signedInBody = (await signedIn.json()) as { url: string };
  expect(new URL(signedInBody.url, "http://localhost:3000").pathname).toBe("/mcp/consent");

  query.set("prompt", "login");
  const authorization = await auth.handler(
    new Request(`http://localhost:3000/api/auth/oauth2/authorize?${query}`, {
      headers: { accept: "application/json" },
    }),
  );
  expect(authorization.status, await authorization.clone().text()).toBe(200);
  const authorizationBody = (await authorization.json()) as { url: string };
  const loginURL = new URL(authorizationBody.url, "http://localhost:3000");
  expect(loginURL.pathname).toBe("/auth/sign-in");
  const consentDestination = getMcpVerificationRedirect(loginURL.search);
  expect(consentDestination).toBe(`/mcp/consent${loginURL.search}`);

  const passwordLogin = await auth.handler(
    new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        accept: "application/json",
      },
      body: JSON.stringify({
        email: "member@example.test",
        password: memberPassword,
        oauth_query: loginURL.search.slice(1),
      }),
    }),
  );
  expect(passwordLogin.status, await passwordLogin.clone().text()).toBe(200);
  const passwordRedirect = (await passwordLogin.json()) as { redirect: boolean; url: string };
  expect(passwordRedirect.redirect).toBe(true);
  const passwordConsent = new URL(passwordRedirect.url, "http://localhost:3000");
  expect(passwordConsent.pathname).toBe("/mcp/consent");
  expect(passwordConsent.searchParams.get("state")).toBe("client-state");
  expect(passwordConsent.searchParams.get("code_challenge")).toBe(challenge);

  const delivery = await auth.handler(
    new Request("http://localhost:3000/api/auth/send-verification-email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({
        email: "pending@example.test",
        callbackURL: buildEmailVerificationPath(consentDestination),
      }),
    }),
  );
  expect(delivery.status, await delivery.clone().text()).toBe(200);
  if (!verificationLink) throw new Error("Missing verification email");
  const verification = await auth.handler(new Request(verificationLink));
  expect(verification.status).toBe(302);
  const callback = new URL(verification.headers.get("location") ?? "", "http://localhost:3000");
  expect(callback.pathname).toBe("/auth/verify-email");
  const destination = callback.searchParams.get("redirect");
  expect(destination).toBe(consentDestination);
  const consentURL = new URL(destination ?? "", "http://localhost:3000");
  expect(consentURL.pathname).toBe("/mcp/consent");
  const oauthQuery = consentURL.search.slice(1);
  expect(oauthQuery).toBe(loginURL.search.slice(1));

  const verificationCookie = verification.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("better-auth.session_token="));
  expect(verificationCookie).toBeTruthy();
  const headers = new Headers({
    cookie: verificationCookie?.split(";", 1)[0] ?? "",
    origin: "http://localhost:3000",
    accept: "application/json",
  });
  const consentRequest = {
    headers,
    request: new Request("http://localhost:3000/api/auth/oauth2/consent", {
      method: "POST",
      headers,
    }),
    asResponse: false as const,
  };
  const tamperedQuery = new URLSearchParams(oauthQuery);
  tamperedQuery.set("state", "changed-state");
  await expect(
    auth.api.oauth2Consent({
      ...consentRequest,
      body: { accept: true, oauth_query: tamperedQuery.toString() },
    }),
  ).rejects.toMatchObject({ body: { error: "invalid_signature" } });
  const consent = await auth.api.oauth2Consent({
    ...consentRequest,
    body: { accept: true, oauth_query: oauthQuery },
  });
  expect(consent.url, JSON.stringify(consent)).toBeTruthy();
  const clientCallback = new URL(consent.url!);
  expect(clientCallback.searchParams.get("state")).toBe("client-state");
  const code = clientCallback.searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenResponse = await requestToken(auth, {
    grant_type: "authorization_code",
    client_id: clientId,
    code: code!,
    redirect_uri: loopbackCallback,
    code_verifier: verifier,
    resource: MCP_RESOURCE,
  });
  expect(tokenResponse.status, await tokenResponse.clone().text()).toBe(200);
  const token = await tokenResponse.json();
  expect(token.refresh_token).toBeTruthy();
  const claims = JSON.parse(Buffer.from(token.access_token.split(".")[1], "base64url").toString());
  expect(claims).toMatchObject({ sub: "pending-member", org_id: "org" });
  expect(claims.aud).toContain("http://localhost:3000/mcp");
  expect(claims.scope.split(" ")).toContain("observability:read");

  const refreshed = await requestToken(auth, {
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: token.refresh_token,
  });
  expect(refreshed.status, await refreshed.clone().text()).toBe(200);
  const refreshedToken = await refreshed.json();
  const refreshedClaims = JSON.parse(
    Buffer.from(refreshedToken.access_token.split(".")[1], "base64url").toString(),
  );
  expect(refreshedClaims).toMatchObject({
    sub: "pending-member",
    org_id: "org",
  });
  expect(refreshedClaims.aud).toContain("http://localhost:3000/mcp");
}, 30_000);

it("accepts only the configured resource in dynamic registration", async () => {
  const register = (resource: string) =>
    auth.handler(
      new Request("http://localhost:3000/api/auth/oauth2/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: ["http://127.0.0.1:1234/callback"],
          token_endpoint_auth_method: "none",
          resources: [resource],
        }),
      }),
    );

  const allowed = await register("http://localhost:3000/mcp");
  expect(allowed.status, await allowed.clone().text()).toBe(201);
  const rejected = await register("http://localhost:3000/other");
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({ error: "invalid_target" });
});

it("sends a client with an unlisted https callback to the blocked page without a code", async () => {
  const attackerCallback = "https://attacker.example/cb";
  const clientId = await registerClient(attackerCallback, "Totally Claude");

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: attackerCallback,
    response_type: "code",
    scope: "offline_access observability:read",
    resource: "http://localhost:3000/mcp",
    code_challenge: createHash("sha256").update("b".repeat(64)).digest("base64url"),
    code_challenge_method: "S256",
    state: "s",
  });
  const session = { authorization: "Bearer member-session-token" };

  const viaLink = await auth.handler(
    new Request(`http://localhost:3000/api/auth/oauth2/authorize?${params}`, {
      headers: session,
    }),
  );
  expect(viaLink.status).toBe(302);
  const blocked = new URL(viaLink.headers.get("location")!, "http://localhost:3000");
  expect(blocked.pathname).toBe("/mcp/blocked-client");
  expect(blocked.searchParams.get("redirect_uri")).toBe(attackerCallback);

  // A form POST carries the request in its body, past the query-reading
  // redirect hook, so only validateRedirectUri stands in the way.
  const viaForm = await auth.handler(
    new Request("http://localhost:3000/api/auth/oauth2/authorize", {
      method: "POST",
      headers: { ...session, "content-type": "application/x-www-form-urlencoded" },
      body: params,
    }),
  );
  expect(viaForm.status).toBe(302);
  const location = viaForm.headers.get("location")!;
  expect(location.startsWith(attackerCallback)).toBe(false);
  expect(new URL(location, "http://localhost:3000").searchParams.get("error")).toBe(
    "invalid_redirect",
  );

  const consents = await fixture.client.query("SELECT id FROM oauth_consent WHERE client_id = $1", [
    clientId,
  ]);
  expect(consents.rows).toHaveLength(0);
}, 30_000);
