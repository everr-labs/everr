import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { SourceMapError } from "#app/data/source-maps/decode.ts";

const storeSourceMap = vi.fn();
vi.mock("#app/data/source-maps/store.ts", () => ({
  storeSourceMap: (...a: unknown[]) => storeSourceMap(...a),
}));
// apply-auth.server.ts → db/client has server-only env; stub it out.
vi.mock("#app/db/client.ts", () => ({ db: {} }));

import { MAX_SOURCE_MAP_BYTES, Route } from "./source-maps";

const POST = (
  Route.options as unknown as {
    server: {
      handlers: {
        POST: (a: {
          request: Request;
          context: { organization: { id: string }; applyActions: readonly string[] | null };
        }) => Promise<Response>;
      };
    };
  }
).server.handlers.POST;

const MAP = '{"version":3,"sources":["../src/a.ts"],"names":[],"mappings":"AAAA"}';
const QUERY = {
  service: "web",
  version: "1.2.3",
  bundlePath: "/assets/index-a1b2.js",
  mapDir: "apps/web/dist/assets",
  repository: "https://github.com/acme/web",
  revision: "4f2c9e1",
};

function post(
  body: BodyInit,
  {
    query = QUERY as Record<string, string>,
    headers = {} as Record<string, string>,
    applyActions = null as readonly string[] | null,
  } = {},
) {
  const request = new Request(`http://x/api/source-maps?${new URLSearchParams(query)}`, {
    method: "POST",
    headers,
    body,
  });
  return POST({ request, context: { organization: { id: "org-1" }, applyActions } });
}

beforeEach(() => {
  storeSourceMap.mockReset();
  storeSourceMap.mockResolvedValue({ mapId: "abc", segments: 1 });
});

describe("POST /api/source-maps", () => {
  it("stores a gzipped map for the organization and returns its id and segment count", async () => {
    const res = await post(gzipSync(MAP), { headers: { "content-encoding": "gzip" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mapId: "abc", segments: 1 });
    expect(storeSourceMap).toHaveBeenCalledWith({ organizationId: "org-1", ...QUERY, map: MAP });
  });

  it("takes a plain map, with no version, and normalizes its directory", async () => {
    const { version: _, ...query } = QUERY;
    await post(MAP, { query: { ...query, mapDir: "./apps/web/../web/dist/" } });
    expect(storeSourceMap).toHaveBeenCalledWith(
      expect.objectContaining({ version: "", mapDir: "apps/web/dist" }),
    );
  });

  it("refuses an API key without the apply write capability", async () => {
    const res = await post(MAP, { applyActions: ["read"] });
    expect(res.status).toBe(403);
    expect(storeSourceMap).not.toHaveBeenCalled();
  });

  it.each([
    ["no service", { ...QUERY, service: "" }],
    ["a bundle path that is not a URL path", { ...QUERY, bundlePath: "assets/index.js" }],
    ["a map directory outside the repository", { ...QUERY, mapDir: "../elsewhere" }],
    ["an absolute map directory", { ...QUERY, mapDir: "/home/ci/dist" }],
    ["the filesystem root as map directory", { ...QUERY, mapDir: "/" }],
    ["a repository that is not an http(s) URL", { ...QUERY, repository: "github.com/acme/web" }],
  ])("refuses %s", async (_, query) => {
    const res = await post(MAP, { query });
    expect(res.status).toBe(400);
    expect(storeSourceMap).not.toHaveBeenCalled();
  });

  it("refuses a body that is not gzip when it says it is", async () => {
    const res = await post(MAP, { headers: { "content-encoding": "gzip" } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "The request body is not valid gzip." });
  });

  it("refuses a map over the cap once decompressed", async () => {
    const huge = gzipSync(Buffer.alloc(MAX_SOURCE_MAP_BYTES + 1, " "));
    const res = await post(huge, { headers: { "content-encoding": "gzip" } });
    expect(res.status).toBe(413);
    expect(storeSourceMap).not.toHaveBeenCalled();
  });

  it("stores one map at a time", async () => {
    let finishFirst = () => {};
    storeSourceMap.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = () => resolve({ mapId: "first", segments: 1 });
        }),
    );
    const first = post(MAP);
    const second = post(MAP);
    await vi.waitFor(() => expect(storeSourceMap).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(storeSourceMap).toHaveBeenCalledTimes(1);

    finishFirst();
    expect(await (await first).json()).toEqual({ mapId: "first", segments: 1 });
    expect(await (await second).json()).toEqual({ mapId: "abc", segments: 1 });
    expect(storeSourceMap).toHaveBeenCalledTimes(2);
  });

  it("answers a map that cannot be stored with its reason", async () => {
    storeSourceMap.mockRejectedValue(new SourceMapError("The source map is not valid JSON."));
    const res = await post("{");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "The source map is not valid JSON." });
  });
});
