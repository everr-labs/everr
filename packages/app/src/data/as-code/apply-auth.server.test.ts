import { storage } from "@composition/storage";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { StorageNotReadyError } from "#app/common/storage-readiness.ts";
import { parseAlertingPrincipal } from "#app/data/alerting/session.ts";
import { querySqlApiWithMeta } from "#app/lib/clickhouse.ts";
import { AuthError } from "#app/lib/org-session.server.ts";
import { Route as KeyApply } from "#app/routes/api/apply.ts";
import { getRouteHandler } from "#app/routes/api/cli/-test-utils.ts";
import { Route as ScopedApply } from "#app/routes/api/cli/orgs/$orgId/apply.ts";
import {
  applyAuthErrorResponse,
  buildApplyContext,
  canApplyMutate,
  extractBearerKey,
  resolveApplyAuth,
  type withApplyAuth,
} from "./apply-auth.server";

const { assertStorageReady } = storage;
const applyResources = vi.fn();
vi.mock("#app/data/as-code/registry.ts", () => ({
  applyResources: (...args: unknown[]) => applyResources(...args),
}));
vi.mock("@composition/entry", () => ({ entry: {} }));
vi.mock("@composition/storage", () => ({
  storage: { assertStorageReady: vi.fn() },
}));
const verifyApiKey = vi.fn();
const getSession = vi.fn();
vi.mock("#app/identity/server.ts", () => ({
  auth: {
    api: {
      verifyApiKey: (...a: unknown[]) => verifyApiKey(...a),
      getSession: (...a: unknown[]) => getSession(...a),
    },
  },
}));
vi.mock("#app/lib/clickhouse.ts", () => ({
  createClickhouseQuery: () => () => Promise.resolve([]),
  querySqlApiWithMeta: vi.fn(),
}));
const findOrganizationForMember = vi.fn();
vi.mock("#app/lib/organization-membership.server.ts", () => ({
  findOrganizationForMember: (...a: unknown[]) => findOrganizationForMember(...a),
}));
let access: "enabled" | "suspended" = "enabled";
vi.mock("@composition/product", () => ({
  product: { forOrganization: async () => ({ access }) },
}));
// Org-name lookup goes through a direct DB select; control its result via orgRows.
let orgRows: unknown[] = [];
vi.mock("#app/db/client.ts", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(orgRows),
        }),
      }),
    }),
  },
}));
vi.mock("#app/db/schema/index.ts", () => ({
  organization: { id: "id", name: "name" },
}));

function headers(map: Record<string, string>): Headers {
  return new Headers(map);
}

beforeEach(() => {
  vi.resetAllMocks();
  access = "enabled";
  orgRows = [{ name: "Acme", metadata: null }];
  findOrganizationForMember.mockResolvedValue({
    id: "org-1",
    name: "Acme",
    metadata: null,
    memberRole: "owner",
  });
});

describe("extractBearerKey", () => {
  it("reads a Bearer token or the x-api-key header, and nothing else", () => {
    expect(extractBearerKey(headers({ authorization: "Bearer ek_abc" }))).toBe("ek_abc");
    expect(extractBearerKey(headers({ "x-api-key": "ek_xyz" }))).toBe("ek_xyz");
    expect(extractBearerKey(headers({}))).toBeNull();
  });
});

describe("resolveApplyAuth", () => {
  it("throws when there is no credential", async () => {
    await expect(resolveApplyAuth(headers({}))).rejects.toThrow(/missing credential/i);
  });

  it("resolves an ek_ key with the apply scope to its org (+name)", async () => {
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      // Real apply keys carry the concrete action set, not a wildcard.
      key: {
        id: "k1",
        referenceId: "org-1",
        permissions: { apply: ["read", "write", "delete"] },
      },
    });
    orgRows = [{ name: "Acme" }];
    const result = await resolveApplyAuth(headers({ authorization: "Bearer ek_abc" }));
    expect(result).toEqual({
      organizationId: "org-1",
      organizationName: "Acme",
      sql: expect.objectContaining({ queryWithMeta: expect.any(Function) }),
      principalId: "apikey:k1",
      applyActions: ["read", "write", "delete"],
    });
    expect(verifyApiKey).toHaveBeenCalledWith({
      body: { key: "ek_abc", configId: "ingest" },
    });
    expect(getSession).not.toHaveBeenCalled();
    await result.sql.queryWithMeta("SELECT 1");
    expect(querySqlApiWithMeta).toHaveBeenCalledWith("SELECT 1", "org-1");
  });

  it("rejects an apply key for a suspended organization", async () => {
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: { id: "k1", referenceId: "org-1", permissions: { apply: ["read"] } },
    });
    access = "suspended";
    const error = await resolveApplyAuth(headers({ authorization: "Bearer ek_abc" })).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ message: "Organization suspended" });
    expect(applyAuthErrorResponse(error)?.status).toBe(403);
  });

  it("rejects a signed-in session for a suspended organization", async () => {
    getSession.mockResolvedValueOnce({
      user: { id: "u" },
      session: { token: "ecli_session" },
    });
    access = "suspended";
    const error = await resolveApplyAuth(
      headers({ authorization: "Bearer ecli_session" }),
      "org-1",
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ message: "Organization suspended" });
    expect(applyAuthErrorResponse(error)?.status).toBe(403);
  });

  it("threads a read-only applyActions through for a read-only key", async () => {
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: {
        id: "k1",
        referenceId: "org-1",
        permissions: { apply: ["read"] },
      },
    });
    orgRows = [{ name: "Acme" }];
    const result = await resolveApplyAuth(headers({ authorization: "Bearer ek_abc" }));
    expect(result.applyActions).toEqual(["read"]);
  });

  it("rejects an ek_ key with no permissions map", async () => {
    // A key with no capabilities grants nothing. Legacy keys are backfilled
    // with explicit capabilities by the 0006 migration, so a null map only
    // reaches here for a key that genuinely has none.
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: { id: "k1", referenceId: "org-1", permissions: null },
    });
    await expect(resolveApplyAuth(headers({ authorization: "Bearer ek_abc" }))).rejects.toThrow(
      /not authorized to apply/i,
    );
  });

  it("rejects an ek_ key that only has the ingest scope", async () => {
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: {
        id: "k1",
        referenceId: "org-1",
        permissions: { ingest: ["write"] },
      },
    });
    await expect(resolveApplyAuth(headers({ authorization: "Bearer ek_abc" }))).rejects.toThrow(
      /not authorized to apply/i,
    );
  });

  // parseAlertingPrincipal trusts this producer and does not re-validate the
  // separator: a principal without one would parse into a plausible wrong
  // actor ("userx" reads as user "userx"). The round trip pins the contract
  // at the only place that builds principals.
  it("emits principals that round-trip through parseAlertingPrincipal", async () => {
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: { id: "k1", referenceId: "org-1", permissions: { apply: ["*"] } },
    });
    const viaKey = await resolveApplyAuth(headers({ authorization: "Bearer ek_abc" }));
    expect(parseAlertingPrincipal(viaKey.principalId)).toEqual({
      kind: "apikey",
      id: "k1",
      display: "apikey:k1",
    });

    getSession.mockResolvedValueOnce({
      session: { token: "ecli_session" },
      user: { id: "u1" },
    });
    const viaSession = await resolveApplyAuth(
      headers({ authorization: "Bearer ecli_session" }),
      "org-1",
    );
    expect(parseAlertingPrincipal(viaSession.principalId)).toEqual({
      kind: "user",
      id: "u1",
      display: "user:u1",
    });
  });

  it("rejects a key whose organization no longer exists", async () => {
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: { id: "k1", referenceId: "org-1", permissions: { apply: ["*"] } },
    });
    orgRows = [];
    await expect(resolveApplyAuth(headers({ authorization: "Bearer ek_abc" }))).rejects.toThrow(
      "Organization not found",
    );
  });

  it("throws when an ek_ key is invalid", async () => {
    verifyApiKey.mockResolvedValueOnce({ valid: false, key: null });
    await expect(resolveApplyAuth(headers({ authorization: "Bearer ek_nope" }))).rejects.toThrow(
      /invalid api key/i,
    );
  });

  it("resolves an account session to the requested org regardless of the active org", async () => {
    getSession.mockResolvedValueOnce({
      user: { id: "u1" },
      session: { token: "ecli_session", activeOrganizationId: "org-1" },
    });
    findOrganizationForMember.mockResolvedValueOnce({
      id: "org-9",
      name: "Globex",
      metadata: null,
      memberRole: "member",
    });
    const result = await resolveApplyAuth(
      headers({ authorization: "Bearer ecli_session" }),
      "org-9",
    );
    expect(result).toEqual({
      organizationId: "org-9",
      organizationName: "Globex",
      sql: expect.objectContaining({ queryWithMeta: expect.any(Function) }),
      principalId: "user:u1",
      applyActions: null,
    });
    expect(findOrganizationForMember).toHaveBeenCalledWith(expect.anything(), "u1", "org-9");
    expect(verifyApiKey).not.toHaveBeenCalled();
  });

  it("throws when the user is no longer a member of the requested org", async () => {
    getSession.mockResolvedValueOnce({
      user: { id: "u1" },
      session: { token: "ecli_session" },
    });
    findOrganizationForMember.mockResolvedValueOnce(undefined);
    await expect(
      resolveApplyAuth(headers({ authorization: "Bearer ecli_session" }), "org-1"),
    ).rejects.toThrow('Not a member of organization "org-1"');
  });

  it("throws when the session is invalid", async () => {
    getSession.mockResolvedValueOnce(null);
    await expect(
      resolveApplyAuth(headers({ authorization: "Bearer ecli_session" }), "org-1"),
    ).rejects.toThrow(/unauthenticated/i);
  });
});

describe("buildApplyContext", () => {
  const sql = { query: vi.fn(), queryColumns: vi.fn(), queryWithMeta: vi.fn(), preview: vi.fn() };
  it("exposes the resolved org as active org and in context.organization", () => {
    const ctx = buildApplyContext({
      organizationId: "org-k",
      organizationName: "Kettle",
      sql,
      principalId: "apikey:1",
      applyActions: ["read", "write", "delete"],
    });
    expect(ctx.session.session.activeOrganizationId).toBe("org-k");
    expect(ctx.session.user.id).toBe("apikey:1");
    expect(ctx.session.principalId).toBe("apikey:1");
    expect(ctx.organization).toEqual({ id: "org-k", name: "Kettle" });
    expect(ctx.applyActions).toEqual(["read", "write", "delete"]);
    expect(ctx.sql).toBe(sql);
  });

  it("derives the audit actor from the principal, key or user", () => {
    const actorFor = (principalId: string) =>
      buildApplyContext({
        organizationId: "org-k",
        organizationName: "Kettle",
        sql,
        principalId,
        applyActions: null,
      }).actor;

    expect(actorFor("apikey:1")).toEqual({
      kind: "apikey",
      id: "1",
      display: "apikey:1",
    });
    expect(actorFor("user:u1")).toEqual({
      kind: "user",
      id: "u1",
      display: "user:u1",
    });
  });
});

describe("canApplyMutate", () => {
  // Session auth (null actions) is unconditional; a key needs write or the
  // wildcard, and an empty array grants nothing (defense in depth).
  it("allows session auth and keys with write or the wildcard, nothing else", () => {
    for (const [actions, expected] of [
      [null, true],
      [["read", "write", "delete"], true],
      [["write"], true],
      [["*"], true],
      [["read"], false],
      [["delete"], false],
      [[], false],
    ] as const) {
      expect(canApplyMutate(actions), JSON.stringify(actions)).toBe(expected);
    }
  });
});

describe("applyAuthErrorResponse", () => {
  it("maps an auth failure to its status with the message", async () => {
    const res = applyAuthErrorResponse(new AuthError("Invalid API key", 401));
    expect(res?.status).toBe(401);
    expect(await res?.json()).toEqual({ error: "Invalid API key" });
  });

  it("returns null for an unknown (non-auth) error so it propagates as 500", () => {
    expect(applyAuthErrorResponse(new Error("connect ECONNREFUSED"))).toBeNull();
    expect(applyAuthErrorResponse(new Error("Unauthenticated"))).toBeNull();
    expect(applyAuthErrorResponse("not an error")).toBeNull();
  });
});

const keyRoute = { path: "/api/apply", route: KeyApply, params: {} };
const scopedRoute = {
  path: "/api/cli/orgs/org-1/apply",
  route: ScopedApply,
  params: { orgId: "org-1" },
};

function postApply({ path, route, params }: typeof keyRoute | typeof scopedRoute, token?: string) {
  const post = getRouteHandler<ReturnType<typeof withApplyAuth>>(route, "POST", path);
  return post({
    request: new Request(`https://example.test${path}`, {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: JSON.stringify({
        repoid: "repo",
        state: { dashboards: [], runbooks: [], alerts: [] },
      }),
    }),
    params,
  });
}

it("requires an API key on /api/apply even for an account session", async () => {
  const response = await postApply(keyRoute, "ecli_session");
  expect(response.status).toBe(401);
  await expect(response.text()).resolves.toContain("API key");
  expect(getSession).not.toHaveBeenCalled();
  expect(applyResources).not.toHaveBeenCalled();
});

it("applies to the organization named in the URL for an account session", async () => {
  getSession.mockResolvedValueOnce({
    user: { id: "u1" },
    session: { token: "ecli_session" },
  });
  const response = await postApply(scopedRoute, "ecli_session");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ organization: { id: "org-1", name: "Acme" } });
  expect(applyResources).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org-1" }));
});

describe.each([keyRoute, scopedRoute])("POST $path", (route) => {
  const apply = (token?: string) => postApply(route, token);

  it("rejects missing credentials and organization-bound sessions", async () => {
    expect((await apply()).status).toBe(401);
    getSession.mockResolvedValue({
      user: { id: "u1" },
      session: { token: "legacy-token", activeOrganizationId: "org-1" },
    });
    expect((await apply("legacy-token")).status).toBe(401);
    expect(applyResources).not.toHaveBeenCalled();
  });

  it("lets unexpected authentication failures propagate", async () => {
    const error = new Error("Database unavailable");
    verifyApiKey.mockRejectedValueOnce(error);
    await expect(apply("ek_write")).rejects.toBe(error);
    expect(applyResources).not.toHaveBeenCalled();
  });

  it("preserves API key permissions on writes", async () => {
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: { id: "k1", referenceId: "org-1", permissions: { apply: ["read"] } },
    });
    expect((await apply("ek_read")).status).toBe(403);
    expect(applyResources).not.toHaveBeenCalled();
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: { id: "k1", referenceId: "org-1", permissions: { apply: ["write"] } },
    });
    expect((await apply("ek_write")).status).toBe(200);
    expect(applyResources).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org-1" }));
  });

  it("returns a retryable setup response for a pending API-key organization", async () => {
    vi.mocked(assertStorageReady).mockImplementationOnce(() => {
      throw new StorageNotReadyError();
    });
    verifyApiKey.mockResolvedValueOnce({
      valid: true,
      key: { id: "key", referenceId: "org-1", permissions: { apply: ["*"] } },
    });
    const response = await apply("ek_pending");
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect(applyResources).not.toHaveBeenCalled();
  });
});
