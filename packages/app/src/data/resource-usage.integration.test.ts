import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

vi.mock("#app/lib/clickhouse.ts", () => ({
  query: vi.fn(),
  querySqlApi: vi.fn(),
}));

import { query } from "#app/lib/clickhouse.ts";
import { type CiRunsStore, jobSpan, openCiRunsStore } from "#app/testing/ci-runs-store.ts";
import {
  getJobResourceUsage,
  getRunResourcePeaks,
  getWorkflowJobResources,
} from "#app/data/resource-usage/server.ts";

let store: CiRunsStore;
const GiB = 1024 ** 3;

/** One sample of a job's runner, as the collector writes it from the Everr action. */
function sample(
  runId: string,
  job: string,
  jobId: string,
  time: string,
  usage: { cores: number[]; memory: number; disk: number },
) {
  const point = (MetricName: string, Value: number, attributes: Record<string, string> = {}) => ({
    MetricName,
    TimeUnix: `2026-06-05 ${time}`,
    StartTimeUnix: "2026-06-05 10:00:00",
    Value,
    ResourceAttributes: { "cicd.pipeline.run.id": runId },
    Attributes: {
      "cicd.pipeline.task.name": job,
      "everr.resource_usage.check_run_id": jobId,
      ...attributes,
    },
  });
  store.insertMetrics(
    "metrics_gauge",
    usage.cores.map((value, core) =>
      point("system.cpu.utilization", value, { "cpu.logical_number": String(core) }),
    ),
  );
  store.insertMetrics("metrics_sum", [
    point("system.memory.limit", 16 * GiB),
    point("system.memory.usage", usage.memory, { "system.memory.state": "used" }),
    point("system.memory.usage", 16 * GiB - usage.memory, { "system.memory.state": "free" }),
    point("system.filesystem.limit", 100 * GiB),
    point("system.filesystem.usage", usage.disk, { "system.filesystem.state": "used" }),
  ]);
}

beforeAll(() => {
  store = openCiRunsStore("everr-resource-usage-");
  vi.mocked(query).mockImplementation(store.query as typeof query);
  sample("1", "test", "11", "10:00:05", { cores: [0.2, 0.4], memory: 4 * GiB, disk: 20 * GiB });
  sample("1", "test", "11", "10:00:10", { cores: [1, 0.6], memory: 15.2 * GiB, disk: 25 * GiB });
  sample("1", "lint", "12", "10:00:05", { cores: [0.1, 0.1], memory: 2 * GiB, disk: 10 * GiB });
  // A re-run of `test`: same run id and job name, but its own job id.
  sample("1", "test", "21", "11:00:05", { cores: [0.3, 0.3], memory: 3 * GiB, disk: 30 * GiB });
  store.insertSpans([
    jobSpan({
      traceId: "trace-1",
      jobId: "11",
      name: "test",
      result: "failure",
      start: "2026-06-05 10:00:00",
      labels: "ubuntu-latest",
    }),
    jobSpan({
      traceId: "trace-1",
      jobId: "21",
      name: "test",
      result: "success",
      start: "2026-06-05 11:00:00",
      labels: "self-hosted,linux",
    }),
  ]);
  // Another run's samples stay out.
  sample("2", "test", "31", "10:00:05", { cores: [1, 1], memory: 16 * GiB, disk: 99 * GiB });
});

afterAll(() => store.close());

describe("getRunResourcePeaks", () => {
  it("reads each job's peak use as a share of its runner", async () => {
    const peaks = await getRunResourcePeaks({ data: { runId: "1" } });
    expect(Object.keys(peaks).sort()).toEqual(["11", "12", "21"]);
    // CPU is the highest average over the cores at one sample, not one core's peak.
    expect(peaks["11"]!.cpu).toBeCloseTo(0.8);
    expect(peaks["11"]!.memory).toBeCloseTo(0.95);
    expect(peaks["11"]!.disk).toBeCloseTo(0.25);
    expect(peaks["12"]!.cpu).toBeCloseTo(0.1);
  });

  it("keeps a re-run job's samples apart from the first attempt's", async () => {
    const peaks = await getRunResourcePeaks({ data: { runId: "1" } });
    expect(peaks["21"]).toEqual({
      cpu: expect.closeTo(0.3),
      memory: expect.closeTo(3 / 16),
      disk: expect.closeTo(0.3),
    });
  });

  it("returns nothing for a run whose jobs didn't report usage", async () => {
    expect(await getRunResourcePeaks({ data: { runId: "3" } })).toEqual({});
  });
});

describe("getJobResourceUsage", () => {
  it("charts only the samples of the job's own attempt", async () => {
    const first = await getJobResourceUsage({ data: { traceId: "trace-1", jobId: "11" } });
    expect(first?.points.map((p) => new Date(p.timestamp).toISOString())).toEqual([
      "2026-06-05T10:00:05.000Z",
      "2026-06-05T10:00:10.000Z",
    ]);
    const rerun = await getJobResourceUsage({ data: { traceId: "trace-1", jobId: "21" } });
    expect(rerun?.points.map((p) => new Date(p.timestamp).toISOString())).toEqual([
      "2026-06-05T11:00:05.000Z",
    ]);
  });
});

describe("getWorkflowJobResources", () => {
  it("spreads each job's peaks across its measured runs, with its runner", async () => {
    const jobs = await getWorkflowJobResources({
      data: {
        timeRange: { from: "2026-06-05T00:00:00.000Z", to: "2026-06-06T00:00:00.000Z" },
        repo: "acme/web",
        workflowName: "CI",
      },
    });
    expect(jobs).toEqual([
      {
        jobName: "test",
        runs: 2,
        measured: 2,
        // The latest run's runner.
        runner: "Self-Hosted",
        labels: "self-hosted,linux",
        cores: 2,
        memoryBytes: 16 * GiB,
        cpu: { median: expect.closeTo(0.55), max: expect.closeTo(0.8) },
        memory: { median: expect.closeTo((0.95 + 3 / 16) / 2), max: expect.closeTo(0.95) },
        disk: { median: expect.closeTo(0.275), max: expect.closeTo(0.3) },
      },
    ]);
  });
});
