import type * as StorageModule from "@composition/storage";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { mockQuery, mockInsert, mockCommand, mockJson, mockInstrumentClickhouseOperation } =
  vi.hoisted(() => ({
    mockQuery: vi.fn(),
    mockInsert: vi.fn(),
    mockCommand: vi.fn(),
    mockJson: vi.fn(),
    mockInstrumentClickhouseOperation: vi.fn(
      async (_attributes: unknown, run: () => Promise<unknown>) => run(),
    ),
  }));

vi.mock("@clickhouse/client", () => ({
  createClient: vi.fn(() => ({
    query: mockQuery,
    insert: mockInsert,
    command: mockCommand,
  })),
}));

vi.mock("../app/env", () => ({
  appEnv: { CLICKHOUSE_SQL_API_PASSWORD: "password" },
}));

vi.mock("@composition/storage", async (importOriginal) => {
  const { storage } = await importOriginal<typeof StorageModule>();
  return { storage: { ...storage, telemetryTenantId: () => undefined } };
});

vi.mock("#app/env/index.ts", () => ({
  env: {
    CLICKHOUSE_URL: "http://localhost:8123",
    CLICKHOUSE_PASSWORD: "password",
    CLICKHOUSE_ADMIN_PASSWORD: "web-app-admin-password",
  },
}));

vi.mock("#app/telemetry/clickhouse.ts", () => ({
  instrumentClickhouseOperation: mockInstrumentClickhouseOperation,
}));

vi.unmock("#app/lib/clickhouse.ts");

import {
  previewSqlApi,
  query,
  queryLines,
  querySqlApi,
  querySqlApiWithMeta,
} from "#app/lib/clickhouse.ts";
import { adminCommand, insertRows } from "#app/lib/clickhouse-writer.ts";

const ORG = "org42";
beforeEach(() => {
  vi.clearAllMocks();
  mockInstrumentClickhouseOperation.mockImplementation(
    async (_attributes: unknown, run: () => Promise<unknown>) => run(),
  );
  mockJson.mockReturnValue([]);
  mockQuery.mockResolvedValue({ json: mockJson });
  mockCommand.mockResolvedValue(undefined);
});

describe("query", () => {
  it("wraps app ClickHouse reads in telemetry", async () => {
    await query("SELECT {n:UInt8}", ORG, { n: 1 });

    expect(mockInstrumentClickhouseOperation).toHaveBeenCalledWith(
      {
        client: "app",
        operation: "QUERY",
      },
      expect.any(Function),
    );
  });

  it("pins UTC while forwarding other query settings", async () => {
    await query("SELECT 1", ORG, undefined, {
      max_execution_time: 30,
      session_timezone: "Asia/Seoul",
    });
    expect(mockQuery).toHaveBeenCalledWith({
      query: "SELECT 1",
      query_params: undefined,
      format: "JSONEachRow",
      clickhouse_settings: { max_execution_time: 30, session_timezone: "UTC" },
    });
  });
});

describe("queryLines", () => {
  const batches = () => [[{ text: '{"n":1}' }, { text: '{"n":2}' }], [{ text: '{"n":3}' }]];
  const answer = () => {
    const close = vi.fn();
    mockQuery.mockResolvedValue({ stream: () => Readable.from(batches()), close });
    return close;
  };

  it("gives each row as the JSON line ClickHouse wrote", async () => {
    answer();
    const lines: string[] = [];
    for await (const line of await queryLines("SELECT n", ORG)) lines.push(line);
    expect(lines).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
  });

  it("releases the connection when the reader stops before the first row", async () => {
    const close = answer();
    const iterator = (await queryLines("SELECT n", ORG))[Symbol.asyncIterator]();
    await iterator.return?.();
    expect(close).toHaveBeenCalledOnce();
  });

  it("releases the connection when the reader stops while it waits for a row", async () => {
    const stalled = new Readable({ objectMode: true, read() {} });
    const close = vi.fn(() => stalled.destroy(new Error("ResultSet has been closed")));
    mockQuery.mockResolvedValue({ stream: () => stalled, close });
    const iterator = (await queryLines("SELECT n", ORG))[Symbol.asyncIterator]();
    const waiting = iterator.next();
    const stopped = iterator.return?.();
    expect(close).toHaveBeenCalledOnce();
    await expect(waiting).resolves.toEqual({ done: true, value: undefined });
    await stopped;
  });
});

describe("querySqlApi", () => {
  it("authenticates with configured credentials and forwards query params", async () => {
    await querySqlApi("SELECT {n:UInt8}", ORG, { n: 1 });

    expect(mockInstrumentClickhouseOperation).toHaveBeenCalledWith(
      {
        client: "sql_api",
        operation: "QUERY",
      },
      expect.any(Function),
    );
    expect(mockQuery).toHaveBeenCalledWith({
      query: "SELECT {n:UInt8}",
      query_params: { n: 1 },
      format: "JSONEachRow",
      auth: { username: "sql_api", password: "password" },
    });
  });

  it("rejects when tenant id is missing", async () => {
    await expect(querySqlApi("SELECT 1", "")).rejects.toThrow(/workspace context/i);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe("querySqlApiWithMeta", () => {
  it("uses JSON format so column metadata is available for empty results", async () => {
    mockJson.mockResolvedValueOnce({
      meta: [
        { name: "route", type: "String" },
        { name: "n", type: "UInt64" },
      ],
      data: [],
    });

    await expect(querySqlApiWithMeta("SELECT 1", ORG)).resolves.toEqual({
      rows: [],
      columns: ["route", "n"],
      columnTypes: ["String", "UInt64"],
    });

    expect(mockQuery).toHaveBeenCalledWith({
      query: "SELECT 1",
      query_params: undefined,
      format: "JSON",
      auth: { username: "sql_api", password: "password" },
    });
  });
});

describe("insertRows", () => {
  it("writes rows through the admin client with the given settings", async () => {
    await insertRows(
      "app.logs",
      [
        {
          organizationId: ORG,
          service_name: "everr",
          body: "hello",
        },
      ],
      { async_insert: 1, wait_for_async_insert: 1 },
    );

    expect(mockInsert).toHaveBeenCalledWith({
      table: "app.logs",
      values: [
        {
          service_name: "everr",
          body: "hello",
        },
      ],
      format: "JSONEachRow",
      clickhouse_settings: {
        async_insert: 1,
        wait_for_async_insert: 1,
      },
    });
  });

  it("does not issue an insert for an empty batch", async () => {
    await insertRows("app.logs", []);

    expect(mockInsert).not.toHaveBeenCalled();
  });
});

describe("adminCommand", () => {
  it("wraps admin commands in telemetry and forwards options", async () => {
    const signal = new AbortController().signal;
    await adminCommand("SELECT 1", { abort_signal: signal });
    expect(mockInstrumentClickhouseOperation).toHaveBeenCalledWith(
      { client: "admin", operation: "QUERY" },
      expect.any(Function),
    );
    expect(mockCommand).toHaveBeenCalledWith({
      query: "SELECT 1",
      abort_signal: signal,
    });
  });
});

describe("previewSqlApi transport compatibility", () => {
  it("preserves header values without coercion", async () => {
    const names = [42];
    const types = [null];
    mockQuery.mockResolvedValueOnce({
      async *stream() {
        yield [names, types, ["value"]].map((values) => ({ json: () => values }));
      },
    });
    const result = await previewSqlApi("SELECT 1", ORG, 10);
    expect(result.columns).toBe(names);
    expect(result.columnTypes).toBe(types);
    expect(result.rows).toEqual([["value"]]);
  });

  it("preserves absent headers from an empty stream", async () => {
    mockQuery.mockResolvedValueOnce({ async *stream() {} });
    expect(await previewSqlApi("SELECT 1", ORG, 10)).toEqual({
      columns: undefined,
      columnTypes: undefined,
      rows: [],
      truncated: false,
    });
  });
});
