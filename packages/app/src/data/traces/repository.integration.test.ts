import type { AttributeOp } from "@everr/telemetry-explorer/filters";
import { TracesRepository } from "@everr/telemetry-explorer/traces";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";

let store: MigratedChdbStore;

function run(sql: string) {
  return store.run(sql);
}

beforeAll(() => {
  store = openMigratedChdbStore("everr-trace-lookup-");
  run("CREATE TABLE app.traces_local AS app.traces");
  run("CREATE TABLE app.traces_local_trace_id_ts AS app.traces_trace_id_ts");
});

afterAll(() => {
  store?.close();
});

// A query parameter as ClickHouse reads it from text: arrays as ['a','b'].
function paramText(value: unknown): string {
  if (!Array.isArray(value)) return String(value);
  const quote = (item: unknown) => `'${String(item).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  return `[${value.map(quote).join(",")}]`;
}

function repo(tableName = "traces") {
  return new TracesRepository(
    {
      async execute<T>(sql: string, params: Record<string, unknown> = {}) {
        for (const [key, value] of Object.entries(params)) {
          const text = paramText(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
          run(`SET param_${key} = '${text}'`);
        }
        const rows = run(sql);
        return (rows ? rows.split("\n").map((line) => JSON.parse(line)) : []) as T[];
      },
    },
    { tableName },
  );
}

function insert(traceId: string, spanId: string, timestamp: string) {
  run(
    `INSERT INTO otel.otel_traces FORMAT JSONEachRow\n${JSON.stringify({
      TraceId: traceId,
      SpanId: spanId,
      Timestamp: timestamp,
      SpanName: spanId,
      ServiceName: "api",
      Duration: 1000000,
      SpanAttributes: { "http.route": "/test" },
      ResourceAttributes: { "service.name": "api", "everr.retention.days": "14" },
    })}`,
  );
}

describe("trace ID lookup against ClickHouse", () => {
  it("returns no spans for an unknown trace", async () => {
    expect(await repo().getTrace({ traceId: "missing" })).toEqual([]);
  });

  it("combines bounds from separate batches and includes the final fractional second", async () => {
    insert("batches", "first", "2026-01-01 12:00:00.123456789");
    insert("batches", "last", "2026-01-03 12:00:00.999999999");
    insert("other", "unrelated", "2026-01-02 12:00:00.000000000");
    const spans = await repo().getTrace({ traceId: "batches" });
    expect(spans.map((span) => span.spanId)).toEqual(["first", "last"]);
    expect(spans[1]?.timestampNs).toBe("1767441600999999999");
    expect(spans[0]?.spanAttributes).toEqual({ "http.route": "/test" });
  });

  it("resolves fresh bounds when more spans arrive", async () => {
    insert("growing", "middle", "2026-01-02 12:00:00");
    const repository = repo();
    expect((await repository.getTrace({ traceId: "growing" })).map((span) => span.spanId)).toEqual([
      "middle",
    ]);
    insert("growing", "earlier", "2026-01-01 12:00:00");
    insert("growing", "later", "2026-01-03 12:00:00");
    expect((await repository.getTrace({ traceId: "growing" })).map((span) => span.spanId)).toEqual([
      "earlier",
      "middle",
      "later",
    ]);
  });

  it("uses the matching lookup table for a configured local table", async () => {
    run(
      `INSERT INTO app.traces_local FORMAT JSONEachRow\n${JSON.stringify({
        TraceId: "local",
        SpanId: "local-span",
        Timestamp: "2026-01-01 12:00:00.999999999",
        SpanName: "local-span",
        ServiceName: "api",
        Duration: 1000000,
        SpanAttributes: { "http.route": "/test" },
        ResourceAttributes: { "service.name": "api" },
      })}`,
    );
    run(
      `INSERT INTO app.traces_local_trace_id_ts FORMAT JSONEachRow\n${JSON.stringify({
        TraceId: "local",
        Start: "2026-01-01 12:00:00",
        End: "2026-01-01 12:00:00",
      })}`,
    );
    const spans = await repo("app.traces_local").getTrace({
      traceId: "local",
    });
    expect(spans.map((span) => span.spanId)).toEqual(["local-span"]);
  });
});

describe("attribute operators against ClickHouse", () => {
  function span(traceId: string, attributes: Record<string, string | number>) {
    run(
      `INSERT INTO traces FORMAT JSONEachRow\n${JSON.stringify({
        TraceId: traceId,
        SpanId: `${traceId}-span`,
        Timestamp: "2026-02-01 12:00:00",
        SpanName: "GET",
        ServiceName: "shop",
        Duration: 1000000,
        SpanAttributes: attributes,
        // The collector fills the keys array on insert; the filters test it.
        SpanAttributesKeys: Object.keys(attributes),
        ResourceAttributes: { "service.name": "shop" },
      })}`,
    );
  }

  beforeAll(() => {
    span("checkout-failed", { "url.path": "/checkout/pay", "http.response.status_code": 503 });
    span("home-ok", { "url.path": "/home", "http.response.status_code": 200 });
  });

  async function tracesWhere(op: AttributeOp, key: string, value: string) {
    const traces = await repo().search({
      fromTs: "2026-02-01 00:00:00",
      toTs: "2026-02-02 00:00:00",
      namespace: [],
      service: [],
      name: "",
      status: "all",
      attributes: [{ source: "span", key, op, values: [value] }],
      limit: 50,
    });
    return traces.map((trace) => trace.traceId).sort();
  }

  it("compares numbers", async () => {
    expect(await tracesWhere("gt", "http.response.status_code", "499")).toEqual([
      "checkout-failed",
    ]);
    expect(await tracesWhere("lte", "http.response.status_code", "200")).toEqual(["home-ok"]);
  });

  it("matches text by substring, its absence and a regular expression", async () => {
    expect(await tracesWhere("contains", "url.path", "CHECKOUT")).toEqual(["checkout-failed"]);
    expect(await tracesWhere("not_contains", "url.path", "checkout")).toEqual(["home-ok"]);
    expect(await tracesWhere("matches", "url.path", "^/h")).toEqual(["home-ok"]);
  });

  it("ignores a comparison whose value is not a number", async () => {
    expect(await tracesWhere("gt", "http.response.status_code", "fast")).toEqual([
      "checkout-failed",
      "home-ok",
    ]);
  });
});
