import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

vi.mock("#app/lib/clickhouse.ts", () => ({
  query: vi.fn(),
  querySqlApi: vi.fn(),
}));

import { query } from "#app/lib/clickhouse.ts";
import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";
import { getJobResourceUsage } from "./resource-usage";

let store: MigratedChdbStore;
const quote = (value: unknown) => `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const GiB = 1024 ** 3;

function insert(table: string, rows: Record<string, unknown>[]) {
  store.run(
    `INSERT INTO ${table} FORMAT JSONEachRow\n${rows.map((r) => JSON.stringify(r)).join("\n")}`,
  );
}

/** The span of one attempt of run 1's `test` job, with its own job id. */
function jobSpan(jobId: string, start: string) {
  const resource = {
    "everr.retention.days": "14",
    "cicd.pipeline.run.id": "1",
    "cicd.pipeline.task.run.id": jobId,
    "cicd.pipeline.task.name": "test",
  };
  return {
    ServiceName: "github-actions",
    TraceId: "trace-1",
    SpanId: `span-${jobId}`,
    ParentSpanId: "root",
    SpanName: "test",
    Timestamp: start,
    Duration: 60e9,
    ResourceAttributes: resource,
    ResourceAttributesKeys: Object.keys(resource),
  };
}

/** One sample of a job's runner, as the collector writes it from the Everr action. */
function sample(jobId: string, time: string, cpu: number, memory: number) {
  const point = (MetricName: string, Value: number, attributes: Record<string, string> = {}) => ({
    ServiceName: "github-actions",
    MetricName,
    MetricUnit: "",
    MetricDescription: "",
    TimeUnix: `2026-06-05 ${time}`,
    StartTimeUnix: "2026-06-05 10:00:00",
    Value,
    ResourceAttributes: { "everr.retention.days": "14", "cicd.pipeline.run.id": "1" },
    Attributes: {
      "cicd.pipeline.task.name": "test",
      "everr.resource_usage.check_run_id": jobId,
      ...attributes,
    },
  });
  insert("metrics_gauge", [point("system.cpu.utilization", cpu, { "cpu.logical_number": "0" })]);
  insert("metrics_sum", [
    { ...point("system.memory.limit", 16 * GiB), AggregationTemporality: 2 },
    {
      ...point("system.memory.usage", memory, { "system.memory.state": "used" }),
      AggregationTemporality: 2,
    },
  ]);
}

beforeAll(() => {
  store = openMigratedChdbStore("everr-resource-usage-");
  store.run("SET session_timezone = 'UTC'");
  vi.mocked(query).mockImplementation((async (sql: string, _org: string, params = {}) => {
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      store.run(`SET param_${key} = ${quote(value)}`);
    }
    const out = store.run(sql);
    return out ? out.split("\n").map((line) => JSON.parse(line)) : [];
  }) as typeof query);

  insert("otel.otel_traces", [
    jobSpan("11", "2026-06-05 10:00:00"),
    jobSpan("21", "2026-06-05 11:00:00"),
  ]);
  // The first attempt of `test`, then its re-run: same run id and job name.
  sample("11", "10:00:05", 0.5, 4 * GiB);
  sample("11", "10:00:10", 0.9, 15 * GiB);
  sample("21", "11:00:05", 0.2, 3 * GiB);
});

afterAll(() => store.close());

describe("getJobResourceUsage", () => {
  it("charts only the samples of the job's own attempt", async () => {
    const first = await getJobResourceUsage({ data: { traceId: "trace-1", jobId: "11" } });
    expect(first?.points.map((p) => new Date(p.timestamp).toISOString())).toEqual([
      "2026-06-05T10:00:05.000Z",
      "2026-06-05T10:00:10.000Z",
    ]);
    expect(first?.summary.memoryPeak).toBe(15 * GiB);

    const rerun = await getJobResourceUsage({ data: { traceId: "trace-1", jobId: "21" } });
    expect(rerun?.points.map((p) => new Date(p.timestamp).toISOString())).toEqual([
      "2026-06-05T11:00:05.000Z",
    ]);
    expect(rerun?.summary.memoryPeak).toBe(3 * GiB);
  });
});
