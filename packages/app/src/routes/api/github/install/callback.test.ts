vi.mock("#app/integrations/github/configuration.ts", () => ({
  getGithubConfiguration: () => ({}),
}));

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("#app/lib/github-install-state.ts", () => ({
  parseInstallState: vi.fn(),
}));

vi.mock("#app/db/client.ts", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(),
    })),
  },
}));

vi.mock("#app/db/schema/index.ts", () => ({
  githubInstallationOrganizations: {
    githubInstallationId: "github_installation_id",
    organizationId: "organization_id",
    status: "status",
    updatedAt: "updated_at",
  },
  member: {
    id: "member_id",
    organizationId: "organization_id",
    userId: "user_id",
    role: "role",
  },
}));

import { db } from "#app/db/client.ts";
import { parseInstallState } from "#app/lib/github-install-state.ts";
import { Route } from "./callback";

const mockedParseInstallState = vi.mocked(parseInstallState);

function getHandler() {
  const routeOptions = Route.options as unknown as {
    server?: {
      handlers?: {
        GET?: (args: { request: Request }) => Promise<Response>;
      };
    };
  };

  const handler = routeOptions.server?.handlers?.GET;
  if (!handler) {
    throw new Error("Missing GET handler for install callback route.");
  }

  return handler as (args: { request: Request }) => Promise<Response>;
}

function selectResult(rows: unknown[]) {
  const limit = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ limit });
  const from = vi.fn().mockReturnValue({ where });
  return { from } as never;
}

function mockDbExistingLink(link: { githubInstallationId: number; organizationId: string }) {
  vi.mocked(db.select)
    .mockReturnValueOnce(selectResult([{ id: "member_1", role: "admin" }]))
    .mockReturnValueOnce(selectResult([link]));
}

function mockDbNoExistingLink() {
  vi.mocked(db.select)
    .mockReturnValueOnce(selectResult([{ id: "member_1", role: "admin" }]))
    .mockReturnValueOnce(selectResult([]));
}

async function mockBetterAuthSession(session: unknown) {
  const { auth } = await import("#app/identity/server.ts");
  vi.mocked(auth.api.getSession).mockResolvedValueOnce(session as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedParseInstallState.mockReturnValue({
    userId: "user_1",
    organizationId: "org_1",
    exp: Math.floor(Date.now() / 1000) + 60,
  });
});

describe("/api/github/install/callback", () => {
  // Relative, so the browser stays on the origin it loaded whatever the server
  // makes of the proxy's forwarded headers
  it("redirects relative to the page, not to the server's view of the URL", async () => {
    const response = await getHandler()({
      request: new Request("http://internal:3000/api/github/install/callback"),
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "/settings/organization/integrations?github_install=error&reason=missing_params",
    );
  });

  it("redirects with already_linked when installation belongs to another org", async () => {
    await mockBetterAuthSession({
      user: { id: "user_1" },
      session: { activeOrganizationId: "org_1" },
    });
    mockDbExistingLink({
      githubInstallationId: 123,
      organizationId: "org_other",
    });

    const handler = getHandler();
    const response = await handler({
      request: new Request(
        "http://localhost/api/github/install/callback?installation_id=123&state=ok",
      ),
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "/settings/organization/integrations?github_install=error&reason=already_linked",
    );
  });

  it("links to the signed org when another org is active", async () => {
    await mockBetterAuthSession({
      user: { id: "user_1" },
      session: { activeOrganizationId: "org_other" },
    });
    mockDbNoExistingLink();

    const values = vi.fn();
    vi.mocked(db.insert).mockReturnValue({ values } as never);

    const response = await getHandler()({
      request: new Request(
        "http://localhost/api/github/install/callback?installation_id=123&state=ok",
      ),
    });

    expect(response.status).toBe(200);
    expect(values).toHaveBeenCalledWith({
      githubInstallationId: 123,
      organizationId: "org_1",
      status: "active",
    });
  });

  it("rejects the callback when membership in the signed org was removed", async () => {
    await mockBetterAuthSession({
      user: { id: "user_1" },
      session: { activeOrganizationId: "org_other" },
    });
    vi.mocked(db.select).mockReturnValueOnce(selectResult([]));

    const response = await getHandler()({
      request: new Request(
        "http://localhost/api/github/install/callback?installation_id=123&state=ok",
      ),
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "/settings/organization/integrations?github_install=error&reason=membership_missing",
    );
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("rejects the callback when the user is an ordinary member", async () => {
    await mockBetterAuthSession({
      user: { id: "user_1" },
      session: { activeOrganizationId: "org_1" },
    });
    vi.mocked(db.select).mockReturnValueOnce(selectResult([{ id: "member_1", role: "member" }]));

    const response = await getHandler()({
      request: new Request(
        "http://localhost/api/github/install/callback?installation_id=123&state=ok",
      ),
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "/settings/organization/integrations?github_install=error&reason=not_authorized",
    );
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("treats an existing link for the same org as a successful reactivation", async () => {
    await mockBetterAuthSession({
      user: { id: "user_1" },
      session: { activeOrganizationId: "org_1" },
    });
    mockDbExistingLink({
      githubInstallationId: 123,
      organizationId: "org_1",
    });

    const where = vi.fn();
    const set = vi.fn().mockReturnValue({ where });
    vi.mocked(db.update).mockReturnValue({ set } as never);

    const handler = getHandler();
    const response = await handler({
      request: new Request(
        "http://localhost/api/github/install/callback?installation_id=123&state=ok",
      ),
    });

    expect(response.status).toBe(200);
    expect(db.update).toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "active",
        updatedAt: expect.any(Date),
      }),
    );
  });

  it("inserts a new link when installation does not exist yet", async () => {
    await mockBetterAuthSession({
      user: { id: "user_1" },
      session: { activeOrganizationId: "org_1" },
    });
    mockDbNoExistingLink();

    const values = vi.fn();
    vi.mocked(db.insert).mockReturnValue({ values } as never);

    const handler = getHandler();
    const response = await handler({
      request: new Request(
        "http://localhost/api/github/install/callback?installation_id=123&state=ok",
      ),
    });

    expect(response.status).toBe(200);
    expect(values).toHaveBeenCalledWith({
      githubInstallationId: 123,
      organizationId: "org_1",
      status: "active",
    });
  });
});
