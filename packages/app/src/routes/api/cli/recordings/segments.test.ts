import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type * as Replay from "#app/data/replay/index.ts";

vi.mock("#app/lib/clickhouse.ts", () => ({
  query: vi.fn(),
  queryLines: vi.fn(),
  querySqlApi: vi.fn(),
  runSqlApiQuery: vi.fn(),
}));

vi.mock("#app/data/replay/index.ts", async (importActual) => ({
  ...(await importActual<typeof Replay>()),
  readSegments: vi.fn(),
}));

import { readSegments } from "#app/data/replay/index.ts";
import { cliOrganizationContext } from "../-test-utils";
import { segmentsHandlers } from "#app/routes/api/cli/recordings/-segments.server.ts";

const mockedReadSegments = vi.mocked(readSegments);

function callSegments(query: string, headers: Record<string, string> = {}) {
  return segmentsHandlers.GET({
    request: new Request(`http://localhost/api/cli/orgs/org-42/recordings/segments?${query}`, {
      headers,
    }),
    context: cliOrganizationContext(),
  });
}

async function* rows(): AsyncGenerator<string> {
  yield '{"segment_index":0,"Body":"[]","event_index":"","piece":"","pieces":"","earlier":0,"later":0}';
}

const READ_AT = new Date("2026-11-14T10:21:42.480Z");
const BODY = `{"format":1,"read_ms":${READ_AT.getTime()}}\n{"segment_index":0,"Body":"[]","event_index":"","piece":"","pieces":"","earlier":0,"later":0}\n{"rows":1}\n`;

beforeEach(() => {
  vi.clearAllMocks();
  mockedReadSegments.mockImplementation(async () => ({ readAt: READ_AT, lines: rows() }));
});

describe("/api/cli/orgs/$orgId/recordings/segments", () => {
  it("returns the segments as uncached JSON lines for the requested organization", async () => {
    const response = await callSegments("stream=9c41e2f0&at=2026-11-14T10:21:41.730Z");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe(BODY);
    expect(mockedReadSegments).toHaveBeenCalledWith("org-42", {
      stream: "9c41e2f0",
      at: new Date("2026-11-14T10:21:41.730Z"),
    });
  });

  it("gzips the lines when the client accepts it", async () => {
    const response = await callSegments("stream=9c41e2f0&at=2026-11-14T10:21:41.730Z", {
      "accept-encoding": "gzip",
    });

    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toBe("accept-encoding");
    const plain = response.body?.pipeThrough(new DecompressionStream("gzip"));
    expect(await new Response(plain).text()).toBe(BODY);
  });

  it("refuses bad parameters with 400 before reading anything", async () => {
    const response = await callSegments("stream=a");

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad_request", message: "Pass --at." });
    expect(mockedReadSegments).not.toHaveBeenCalled();
  });

  it("hides an unexpected error behind a 500", async () => {
    mockedReadSegments.mockRejectedValue(new Error("ClickHouse said: secret detail"));

    const response = await callSegments("stream=8fa44e8b&at=2026-11-14T10:21:41.730Z");

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"internal"}');
  });
});
