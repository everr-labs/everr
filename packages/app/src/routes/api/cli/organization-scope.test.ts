import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { dashboards, member, organization, user } from "#app/db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "#app/server/alerting/testing/pglite-database.ts";
import { getRouteHandler } from "./-test-utils";
import { Route as Account } from "./account";
import { Route as Capabilities } from "./capabilities";
import { Route as LegacyMe } from "./me";
import { Route as Apply } from "./orgs/$orgId/apply";
import { Route as Me } from "./orgs/$orgId/me";
import { Route as List } from "./orgs/$orgId/resources";
import { Route as Resource } from "./orgs/$orgId/resources/$kind/$project/$slug";
import { Route as Adopt } from "./orgs/$orgId/resources/$kind/$project/$slug/adopt";
import { Route as Sql } from "./orgs/$orgId/sql";

const ACCOUNT_TOKEN = "ecli_new-credential";
const LEGACY_TOKEN = "legacy-credential";
const REPO = "github.com/test/app";
const IDENTITY = { id: "alice", email: "alice@example.test", name: "Alice" };
const ALPHA = { id: "org-alpha", name: "Alpha" };
const BETA = { id: "org-beta", name: "Beta" };
const resourceParams = { kind: "dashboard", project: "default", slug: "overview" };
const { getSession, verifyApiKey, querySqlApi, forOrganization, mergeTelemetryIdentity } =
  vi.hoisted(() => ({
    getSession: vi.fn(),
    verifyApiKey: vi.fn(),
    querySqlApi: vi.fn(),
    forOrganization: vi.fn(),
    mergeTelemetryIdentity: vi.fn(),
  }));
let standalone: boolean;
let database: TestDatabase;

vi.mock("#app/db/client.ts", () => ({
  get db() {
    return database.db;
  },
}));
vi.mock("#app/identity/server.ts", () => ({ auth: { api: { getSession, verifyApiKey } } }));
vi.mock("#app/lib/clickhouse.ts", () => ({
  createClickhouseQuery: () => vi.fn(),
  querySqlApi,
}));
vi.mock(import("#app/telemetry/identity.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  mergeTelemetryIdentity,
}));
vi.mock("@composition/product", () => ({ product: { forOrganization } }));
vi.mock(import("@composition/entry"), async (importOriginal) => {
  const { entry } = await importOriginal();
  return {
    entry: {
      ...entry,
      get getEntryState() {
        return standalone ? entry.getEntryState : undefined;
      },
    },
  };
});

type Route = { options: unknown };
type Method = "GET" | "POST" | "DELETE";

function request(
  route: Route,
  method: Method,
  {
    path,
    params = {},
    token = ACCOUNT_TOKEN,
    body,
  }: {
    path: string;
    params?: Record<string, string>;
    token?: string;
    body?: string;
  },
) {
  const handler = getRouteHandler<
    (args: { request: Request; params: Record<string, string> }) => Promise<Response>
  >(route, method, path);
  return handler({
    request: new Request(`https://everr.example.test/api/cli/${path}`, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
    }),
    params,
  });
}

function account(token?: string) {
  return request(Account, "GET", { path: "account", token });
}

function createOrganization(data: { id: string; name: string }) {
  return database.db.insert(organization).values({ ...data, slug: data.id, createdAt: new Date() });
}

function joinOrganization(organizationId: string) {
  return database.db.insert(member).values({
    id: organizationId,
    userId: IDENTITY.id,
    organizationId,
    role: "member",
    createdAt: new Date(),
  });
}

function apply(orgId: string, title: string, { dryRun = false, token = ACCOUNT_TOKEN } = {}) {
  return request(Apply, "POST", {
    path: `orgs/${orgId}/apply`,
    params: { orgId },
    token,
    body: JSON.stringify({
      dryRun,
      repoid: REPO,
      state: {
        runbooks: [],
        alerts: [],
        dashboards: [
          {
            path: "overview.yaml",
            resource: {
              kind: "Dashboard",
              metadata: { name: "overview" },
              spec: { display: { name: title }, panels: {}, layouts: [] },
            },
          },
        ],
      },
    }),
  });
}

function show(orgId: string) {
  return request(Resource, "GET", {
    path: `orgs/${orgId}/resources/dashboard/default/overview`,
    params: { orgId, ...resourceParams },
  });
}

function sql(orgId: string) {
  return request(Sql, "POST", { path: `orgs/${orgId}/sql`, params: { orgId }, body: "SELECT 1" });
}

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database?.close();
});

beforeEach(async () => {
  vi.resetAllMocks();
  standalone = false;
  await database.truncate();
  await database.db.insert(user).values(IDENTITY);
  await createOrganization(ALPHA);
  await joinOrganization(ALPHA.id);
  forOrganization.mockResolvedValue({ access: "enabled" });
  getSession.mockImplementation(async ({ headers }: { headers: Headers }) => {
    const credential = headers.get("authorization");
    if (credential === `Bearer ${ACCOUNT_TOKEN}` || credential === `Bearer ${LEGACY_TOKEN}`) {
      return {
        session: { token: credential.slice("Bearer ".length), activeOrganizationId: ALPHA.id },
        user: IDENTITY,
      };
    }
    return null;
  });
});

describe("CLI organization routes", () => {
  it("advertises selection without credentials and requires a valid session for account discovery", async () => {
    const capability = await request(Capabilities, "GET", { path: "capabilities", token: "" });
    expect(capability.headers.get("Cache-Control")).toBe("no-store");
    await expect(capability.json()).resolves.toEqual({ organizationSelection: true });
    expect(getSession).not.toHaveBeenCalled();
    expect((await account("expired")).status).toBe(401);
  });

  it("discovers all current memberships for an account and only the original scope for a legacy session", async () => {
    await createOrganization(BETA);
    await joinOrganization(BETA.id);
    const response = await account();
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      userId: IDENTITY.id,
      email: IDENTITY.email,
      name: IDENTITY.name,
      organizations: [ALPHA, BETA],
      legacyOrganizationId: null,
    });
    expect(getSession).toHaveBeenLastCalledWith({
      headers: expect.any(Headers),
      query: { disableCookieCache: true },
    });
    const legacy = await account(LEGACY_TOKEN);
    await expect(legacy.json()).resolves.toMatchObject({
      organizations: [ALPHA],
      legacyOrganizationId: ALPHA.id,
    });

    const legacyMe = (token: string) => request(LegacyMe, "GET", { path: "me", token });
    expect((await legacyMe(ACCOUNT_TOKEN)).status).toBe(403);
    expect((await legacyMe(LEGACY_TOKEN)).status).toBe(200);
    expect(
      (
        await request(Me, "GET", {
          path: `orgs/${BETA.id}/me`,
          params: { orgId: BETA.id },
          token: LEGACY_TOKEN,
        })
      ).status,
    ).toBe(403);

    await database.db.delete(member).where(eq(member.organizationId, ALPHA.id));
    expect((await legacyMe(LEGACY_TOKEN)).status).toBe(403);
    await expect((await account(LEGACY_TOKEN)).json()).resolves.toMatchObject({
      organizations: [],
      legacyOrganizationId: ALPHA.id,
    });
    await expect((await account()).json()).resolves.toMatchObject({ organizations: [BETA] });
  });

  it("uses request membership, suspension, SQL access, and telemetry for each concurrent target", async () => {
    await createOrganization(BETA);
    await joinOrganization(BETA.id);
    querySqlApi.mockImplementation(async (_sql: string, organizationId: string) => [
      { organizationId },
    ]);

    const [alpha, beta] = await Promise.all([sql(ALPHA.id), sql(BETA.id)]);
    expect(await alpha.text()).toBe(`${JSON.stringify({ organizationId: ALPHA.id })}\n`);
    expect(await beta.text()).toBe(`${JSON.stringify({ organizationId: BETA.id })}\n`);
    expect(mergeTelemetryIdentity).toHaveBeenCalledWith({
      userId: IDENTITY.id,
      organizationId: ALPHA.id,
    });
    expect(mergeTelemetryIdentity).toHaveBeenCalledWith({
      userId: IDENTITY.id,
      organizationId: BETA.id,
    });

    querySqlApi.mockClear();
    mergeTelemetryIdentity.mockClear();
    forOrganization.mockResolvedValueOnce({ access: "suspended" });
    expect((await sql(BETA.id)).status).toBe(403);
    await database.db.delete(member).where(eq(member.organizationId, BETA.id));
    expect((await sql(BETA.id)).status).toBe(403);
    expect(querySqlApi).not.toHaveBeenCalled();
    expect(mergeTelemetryIdentity).not.toHaveBeenCalled();
  });

  it("isolates apply, show, list, adopt, and delete for identically named resources", async () => {
    await createOrganization(BETA);
    await joinOrganization(BETA.id);
    expect((await apply(ALPHA.id, "Alpha dashboard")).status).toBe(200);
    expect((await apply(BETA.id, "Beta dashboard")).status).toBe(200);
    const plan = await apply(BETA.id, "Updated Beta", { dryRun: true });
    await expect(plan.json()).resolves.toMatchObject({ dryRun: true, organization: BETA });
    const title = (name: string) => ({ spec: { display: { name } } });
    await expect((await show(BETA.id)).json()).resolves.toMatchObject(title("Beta dashboard"));
    const updated = await apply(BETA.id, "Updated Beta");
    await expect(updated.json()).resolves.toMatchObject({ dryRun: false, organization: BETA });
    const [alpha, beta] = await Promise.all([show(ALPHA.id), show(BETA.id)]);
    await expect(alpha.json()).resolves.toMatchObject(title("Alpha dashboard"));
    await expect(beta.json()).resolves.toMatchObject(title("Updated Beta"));

    const adoptedRepo = "github.com/test/adopter";
    const adoption = await request(Adopt, "POST", {
      path: `orgs/${BETA.id}/resources/dashboard/default/overview/adopt`,
      params: { orgId: BETA.id, ...resourceParams },
      body: JSON.stringify({ repoid: adoptedRepo }),
    });
    await expect(adoption.json()).resolves.toMatchObject({
      repoid: adoptedRepo,
      alreadyOwned: false,
    });
    const list = (orgId: string) =>
      request(List, "GET", { path: `orgs/${orgId}/resources?kind=dashboard`, params: { orgId } });
    await expect((await list(ALPHA.id)).json()).resolves.toMatchObject([{ repoid: REPO }]);
    await expect((await list(BETA.id)).json()).resolves.toMatchObject([{ repoid: adoptedRepo }]);

    const deleted = await request(Resource, "DELETE", {
      path: `orgs/${BETA.id}/resources/dashboard/default/overview`,
      params: { orgId: BETA.id, ...resourceParams },
    });
    expect(deleted.status).toBe(200);
    expect((await show(BETA.id)).status).toBe(404);
    await expect((await show(ALPHA.id)).json()).resolves.toMatchObject(title("Alpha dashboard"));
  });

  it("checks a key's target on preview and write and retains read-only permissions", async () => {
    verifyApiKey.mockResolvedValue({
      valid: true,
      key: { id: "key", referenceId: ALPHA.id, permissions: { apply: ["read"] } },
    });
    const token = "ek_read_only";
    expect((await apply(BETA.id, "Wrong org", { token, dryRun: true })).status).toBe(403);
    expect((await apply(BETA.id, "Wrong org", { token })).status).toBe(403);
    expect(forOrganization).not.toHaveBeenCalled();
    expect((await apply(ALPHA.id, "Preview only", { token, dryRun: true })).status).toBe(200);
    expect((await apply(ALPHA.id, "No write", { token })).status).toBe(403);
    expect(await database.db.select().from(dashboards)).toEqual([]);
  });

  it("rejects foreign standalone targets and keeps the installation setup diagnostics", async () => {
    standalone = true;
    expect((await sql(BETA.id)).status).toBe(403);
    expect((await apply(BETA.id, "Wrong org", { dryRun: true })).status).toBe(403);
    expect(querySqlApi).not.toHaveBeenCalled();

    await createOrganization(BETA);
    await expect(account()).rejects.toThrow("This installation contains multiple organizations");
    await database.db.delete(organization);
    const unavailable = await account();
    expect(unavailable.status).toBe(403);
    await expect(unavailable.text()).resolves.toContain("Complete initial setup at /setup");
  });
});
