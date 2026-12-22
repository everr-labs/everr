import type * as ResourceAdminServerTypes from "#app/data/as-code/resource-admin.server.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { adoptResource, ReservedProjectError } from "#app/data/as-code/resource-admin.server.ts";
import { cliOrganizationContext } from "../../../../-test-utils";
import { adoptHandlers } from "#app/routes/api/cli/resources/-adopt.server.ts";

vi.mock("#app/db/client.ts", () => ({
  db: { select: vi.fn(), delete: vi.fn(), update: vi.fn() },
}));

vi.mock("#app/data/as-code/resource-admin.server.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof ResourceAdminServerTypes>()),
  adoptResource: vi.fn(),
}));

const mockedAdopt = vi.mocked(adoptResource);

const url = "http://localhost/api/cli/orgs/org-42/resources/dashboard/default/errors/adopt";
const params = { kind: "dashboard", project: "default", slug: "errors" };
const context = cliOrganizationContext();

function post(body: unknown, p = params): Promise<Response> {
  return adoptHandlers.POST({
    request: new Request(url, { method: "POST", body: JSON.stringify(body) }),
    context,
    params: p,
  });
}

beforeEach(() => vi.clearAllMocks());

describe("POST .../adopt", () => {
  it("reassigns the repoid and reports the outcome", async () => {
    mockedAdopt.mockResolvedValueOnce({ found: true, alreadyOwned: false });
    const res = await post({ repoid: "github.com/acme/app" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      kind: "dashboard",
      project: "default",
      slug: "errors",
      repoid: "github.com/acme/app",
      alreadyOwned: false,
    });
    expect(mockedAdopt).toHaveBeenCalledWith(
      "org-42",
      "dashboard",
      "default",
      "errors",
      "github.com/acme/app",
    );
  });

  it("reports already-owned as a no-op success", async () => {
    mockedAdopt.mockResolvedValueOnce({ found: true, alreadyOwned: true });
    const res = await post({ repoid: "github.com/acme/app" });
    expect(res.status).toBe(200);
    expect((await res.json()).alreadyOwned).toBe(true);
  });

  it("404s when the resource is missing", async () => {
    mockedAdopt.mockResolvedValueOnce({ found: false, alreadyOwned: false });
    const res = await post({ repoid: "github.com/acme/app" });
    expect(res.status).toBe(404);
  });

  it("400s on empty repoid", async () => {
    const res = await post({ repoid: "" });
    expect(res.status).toBe(400);
    expect(mockedAdopt).not.toHaveBeenCalled();
  });

  it("403s when the admin layer rejects the reserved project", async () => {
    mockedAdopt.mockRejectedValueOnce(new ReservedProjectError("adopted"));
    const res = await post(
      { repoid: "github.com/acme/app" },
      {
        kind: "dashboard",
        project: "built-in",
        slug: "log-overview",
      },
    );
    expect(res.status).toBe(403);
  });
});
