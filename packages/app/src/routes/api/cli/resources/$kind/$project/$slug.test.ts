import type * as ResourceAdminServerTypes from "#app/data/as-code/resource-admin.server.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  deleteResource,
  getResource,
  ReservedProjectError,
} from "#app/data/as-code/resource-admin.server.ts";
import { cliOrganizationContext } from "../../../-test-utils";
import { resourceHandlers } from "#app/routes/api/cli/resources/-resource.server.ts";

vi.mock("#app/db/client.ts", () => ({
  db: { select: vi.fn(), delete: vi.fn(), update: vi.fn() },
}));

vi.mock("#app/data/as-code/resource-admin.server.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof ResourceAdminServerTypes>()),
  getResource: vi.fn(),
  deleteResource: vi.fn(),
}));

const mockedGet = vi.mocked(getResource);
const mockedDelete = vi.mocked(deleteResource);

const params = { kind: "dashboard", project: "default", slug: "errors" };
const context = cliOrganizationContext();

beforeEach(() => vi.clearAllMocks());

describe("GET .../$kind/$project/$slug", () => {
  it("returns the stored document", async () => {
    mockedGet.mockResolvedValueOnce({ kind: "Dashboard", metadata: {} });
    const res = await resourceHandlers.GET({
      context,
      params,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "Dashboard", metadata: {} });
    expect(mockedGet).toHaveBeenCalledWith("org-42", "dashboard", "default", "errors");
  });

  it("404s when the resource is missing", async () => {
    mockedGet.mockResolvedValueOnce(null);
    const res = await resourceHandlers.GET({
      context,
      params,
    });
    expect(res.status).toBe(404);
  });

  it("400s on unknown kind", async () => {
    const res = await resourceHandlers.GET({
      context,
      params: { ...params, kind: "nope" },
    });
    expect(res.status).toBe(400);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it("serves a built-in dashboard from the catalog, not the database", async () => {
    const res = await resourceHandlers.GET({
      context,
      params: { kind: "dashboard", project: "built-in", slug: "log-overview" },
    });
    expect(res.status).toBe(200);
    const document = (await res.json()) as { kind: string };
    expect(document.kind).toBe("Dashboard");
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it.each([
    { kind: "dashboard", slug: "nope" },
    { kind: "runbook", slug: "log-overview" },
  ])("404s built-in $kind/$slug without touching the database", async ({ kind, slug }) => {
    const res = await resourceHandlers.GET({
      context,
      params: { kind, project: "built-in", slug },
    });
    expect(res.status).toBe(404);
    expect(mockedGet).not.toHaveBeenCalled();
  });
});

describe("DELETE .../$kind/$project/$slug", () => {
  it("deletes and returns ok", async () => {
    mockedDelete.mockResolvedValueOnce(true);
    const res = await resourceHandlers.DELETE({
      context,
      params,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      kind: "dashboard",
      project: "default",
      slug: "errors",
    });
  });

  it("404s when nothing was deleted", async () => {
    mockedDelete.mockResolvedValueOnce(false);
    const res = await resourceHandlers.DELETE({
      context,
      params,
    });
    expect(res.status).toBe(404);
  });

  it("403s when the admin layer rejects the reserved project", async () => {
    mockedDelete.mockRejectedValueOnce(new ReservedProjectError("deleted"));
    const res = await resourceHandlers.DELETE({
      context,
      params: { kind: "dashboard", project: "built-in", slug: "log-overview" },
    });
    expect(res.status).toBe(403);
  });
});
