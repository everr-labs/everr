import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";
import { interpolateVariables } from "../../interpolate";
import { BUILTIN_DASHBOARDS } from ".";

const AT = "2026-12-01 12:00:00";
const MIB = 1024 * 1024;

let store: MigratedChdbStore;

function insert(table: string, rows: Record<string, unknown>[]) {
  store.run(
    `INSERT INTO ${table} FORMAT JSONEachRow\n${rows.map((r) => JSON.stringify(r)).join("\n")}`,
  );
}

function runPanel(dashboard: string, panel: string, service: string) {
  const document = BUILTIN_DASHBOARDS.find((d) => d.id === dashboard)!.document;
  const { queries } = document.spec.panels[panel]!.spec as unknown as {
    queries: { spec: { plugin: { spec: { query: string } } } }[];
  };
  const rows = store.run(
    interpolateVariables(queries[0]!.spec.plugin.spec.query, {
      service: [service],
      namespace: ["(none)"],
    }),
  );
  return rows.split("\n").map((line) => JSON.parse(line));
}

function heapPoints(service: string, limitMetric: string) {
  const point = (MetricName: string, space: string, mib: number) => ({
    ServiceName: service,
    ResourceAttributes: { "service.name": service, "everr.tenant.id": "1" },
    MetricName,
    MetricUnit: "By",
    MetricDescription: "",
    Attributes: { "v8js.heap.space.name": space },
    TimeUnix: AT,
    StartTimeUnix: AT,
    Value: mib * MIB,
  });
  insert("metrics_gauge", [
    point("v8js.memory.heap.used", "new_space", 10),
    point("v8js.memory.heap.used", "old_space", 20),
  ]);
  insert("metrics_sum", [point(limitMetric, "new_space", 20), point(limitMetric, "old_space", 40)]);
}

function span(service: string, SpanKind: string, SpanAttributes: Record<string, string>) {
  return {
    Timestamp: `${AT}.000000000`,
    TraceId: `trace-${service}`,
    SpanId: `${service}-${SpanKind}`,
    SpanName: "call",
    SpanKind,
    ServiceName: service,
    ResourceAttributes: { "service.name": service, "everr.tenant.id": "1" },
    SpanAttributes,
    Duration: 1_000_000,
    StatusCode: "Error",
  };
}

beforeAll(() => {
  store = openMigratedChdbStore("everr-dashboards-");
  heapPoints("current", "v8js.memory.heap.space.size");
  heapPoints("older", "v8js.memory.heap.limit");
  for (const [service, status, invocation] of [
    ["current", "rpc.status_code", "faas.invocation.id"],
    ["older", "rpc.response.status_code", "faas.invocation_id"],
  ] as const) {
    insert("traces", [
      span(service, "Server", {
        "rpc.system.name": "grpc",
        [status]: "NOT_FOUND",
        "faas.trigger": "http",
        [invocation]: "af9d5aa4",
      }),
      span(service, "Client", { "rpc.system.name": "grpc", [status]: "UNAVAILABLE" }),
    ]);
  }
  store.run("SET param_from = '2026-12-01 11:00:00'");
  store.run("SET param_to = '2026-12-01 13:00:00'");
  store.run("SET param_step = 60");
}, 60_000);

afterAll(() => store.close());

describe.each(["current", "older"])("with %s attribute and metric names", (service) => {
  it("sums the heap limit across heap spaces", () => {
    expect(runPanel("nodejs-runtime", "headroom", service)).toEqual([{ pct: 50 }]);
    expect(
      Object.fromEntries(
        runPanel("nodejs-runtime", "heap-vs-limit", service).map((r) => [r.series, r.mb]),
      ),
    ).toEqual({ used: 30, limit: 60 });
  });

  it("reads the RPC status code", () => {
    expect(runPanel("rpc-services", "by-status", service)).toMatchObject([
      { status_code: "NOT_FOUND" },
    ]);
    expect(runPanel("rpc-services", "outbound-by-status", service)).toMatchObject([
      { status_code: "UNAVAILABLE" },
    ]);
    expect(runPanel("rpc-services", "failing-methods", service)).toMatchObject([
      { sample_status: "NOT_FOUND" },
    ]);
  });

  it("reads the invocation id of a failed invocation", () => {
    expect(runPanel("serverless-functions", "recent-failures", service)).toMatchObject([
      { invocation_id: "af9d5aa4" },
    ]);
  });
});
