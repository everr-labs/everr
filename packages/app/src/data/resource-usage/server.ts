import { z } from "zod";
import type { ClickhouseQuery } from "#app/lib/clickhouse.ts";
import { median } from "#app/lib/numeric.ts";
import { getRunnerPricing } from "#app/lib/runner-pricing.ts";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";
import { WorkflowScopeSchema, scopeConditions, scopeParams } from "../ci-scope";
import { IN_TRACE_WINDOW, jobRunsSql, RAN, TRACE_WINDOW } from "../run-query-helpers";
import type {
  JobResourcePeak,
  JobResources,
  JobResourceUsage,
  PeakSpread,
  ResourceUsagePoint,
  ResourceUsageSummary,
} from "./schemas";

interface RawMetricRow {
  metricName: string;
  timestamp: string;
  value: string;
  cpuLogicalNumber: string;
  memoryState: string;
  filesystemState: string;
  networkDirection: string;
  networkInterface: string;
}

// The Everr action tags each sample with its job's check run id, which on
// GitHub is the job's id. Matching on it keeps a job's attempts apart: every
// attempt of a run shares its run id and job names.
const JOB_SAMPLE = "Attributes['everr.resource_usage.check_run_id']";

function aggregatePoints(rows: RawMetricRow[]): ResourceUsagePoint[] {
  const byTimestamp = new Map<
    number,
    {
      cpuValues: number[];
      memoryUsed: number;
      memoryLimit: number;
      memoryUtilization: number;
      filesystemUsed: number;
      filesystemLimit: number;
      filesystemUtilization: number;
      networkByInterface: Map<string, { receive: number; transmit: number }>;
    }
  >();

  for (const row of rows) {
    const ts = Number(row.timestamp);
    if (!byTimestamp.has(ts)) {
      byTimestamp.set(ts, {
        cpuValues: [],
        memoryUsed: 0,
        memoryLimit: 0,
        memoryUtilization: 0,
        filesystemUsed: 0,
        filesystemLimit: 0,
        filesystemUtilization: 0,
        networkByInterface: new Map(),
      });
    }
    const bucket = byTimestamp.get(ts);
    if (!bucket) continue;
    const value = Number(row.value);

    switch (row.metricName) {
      case "system.cpu.utilization":
        bucket.cpuValues.push(value * 100);
        break;
      case "system.memory.usage":
        if (row.memoryState === "used") bucket.memoryUsed = value;
        break;
      case "system.memory.limit":
        bucket.memoryLimit = value;
        break;
      case "system.memory.utilization":
        bucket.memoryUtilization = value * 100;
        break;
      case "system.filesystem.usage":
        if (row.filesystemState === "used") bucket.filesystemUsed = value;
        break;
      case "system.filesystem.limit":
        bucket.filesystemLimit = value;
        break;
      case "system.filesystem.utilization":
        bucket.filesystemUtilization = value * 100;
        break;
      case "system.network.io": {
        const iface = row.networkInterface || "unknown";
        if (!bucket.networkByInterface.has(iface)) {
          bucket.networkByInterface.set(iface, {
            receive: 0,
            transmit: 0,
          });
        }
        const net = bucket.networkByInterface.get(iface);
        if (net) {
          if (row.networkDirection === "receive") net.receive = value;
          else if (row.networkDirection === "transmit") net.transmit = value;
        }
        break;
      }
      default:
        break;
    }
  }

  const sortedTimestamps = [...byTimestamp.keys()].sort((a, b) => a - b);

  return sortedTimestamps.flatMap((ts) => {
    const bucket = byTimestamp.get(ts);
    if (!bucket) return [];
    const cpuAvg =
      bucket.cpuValues.length > 0
        ? bucket.cpuValues.reduce((a, b) => a + b, 0) / bucket.cpuValues.length
        : 0;
    const cpuMax = bucket.cpuValues.length > 0 ? Math.max(...bucket.cpuValues) : 0;

    let networkReceive = 0;
    let networkTransmit = 0;
    for (const net of bucket.networkByInterface.values()) {
      networkReceive += net.receive;
      networkTransmit += net.transmit;
    }

    return {
      timestamp: ts,
      cpuAvg,
      cpuMax,
      memoryUsed: bucket.memoryUsed,
      memoryLimit: bucket.memoryLimit,
      memoryUtilization: bucket.memoryUtilization,
      filesystemUsed: bucket.filesystemUsed,
      filesystemLimit: bucket.filesystemLimit,
      filesystemUtilization: bucket.filesystemUtilization,
      networkReceive,
      networkTransmit,
    };
  });
}

function deriveSummary(points: ResourceUsagePoint[]): ResourceUsageSummary {
  if (points.length === 0) {
    return {
      cpuAvg: 0,
      cpuPeak: 0,
      memoryPeak: 0,
      memoryLimit: 0,
      filesystemPeak: 0,
      filesystemLimit: 0,
      networkTotalReceive: 0,
      networkTotalTransmit: 0,
    };
  }

  let cpuSum = 0;
  let cpuPeak = 0;
  let memoryPeak = 0;
  let filesystemPeak = 0;

  for (const p of points) {
    cpuSum += p.cpuAvg;
    cpuPeak = Math.max(cpuPeak, p.cpuMax);
    memoryPeak = Math.max(memoryPeak, p.memoryUsed);
    filesystemPeak = Math.max(filesystemPeak, p.filesystemUsed);
  }

  const last = points[points.length - 1];

  return {
    cpuAvg: cpuSum / points.length,
    cpuPeak,
    memoryPeak,
    memoryLimit: last.memoryLimit,
    filesystemPeak,
    filesystemLimit: last.filesystemLimit,
    networkTotalReceive: last.networkReceive,
    networkTotalTransmit: last.networkTransmit,
  };
}

function deriveSampleInterval(points: ResourceUsagePoint[]): number {
  if (points.length < 2) return 5;
  const intervals: number[] = [];
  for (let i = 1; i < Math.min(points.length, 10); i++) {
    intervals.push((points[i].timestamp - points[i - 1].timestamp) / 1000);
  }
  return Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length);
}

export const getJobResourceUsage = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(z.object({ traceId: z.string(), jobId: z.string() }))
  .handler(
    async ({
      data: { traceId, jobId },
      context: { clickhouse },
    }): Promise<JobResourceUsage | null> => {
      const identifierSql = `
      ${TRACE_WINDOW}
      SELECT anyLast(toString(ResourceAttributes.\`cicd.pipeline.run.id\`)) as runId
      FROM traces
      WHERE TraceId = {traceId:String}
        AND ${IN_TRACE_WINDOW}
        AND toString(ResourceAttributes.\`cicd.pipeline.task.run.id\`) = {jobId:String}
    `;

      const [ids] = await clickhouse.query<{ runId: string }>(identifierSql, { traceId, jobId });
      if (!ids?.runId) return null;

      // TimeUnix is DateTime, not DateTime64, so toUnixTimestamp64Milli
      // rejects it: that function validates its argument with isDateTime64.
      const metricsSql = `
      SELECT
        MetricName as metricName,
        toUnixTimestamp(TimeUnix) * 1000 as timestamp,
        Value as value,
        Attributes['cpu.logical_number'] as cpuLogicalNumber,
        Attributes['system.memory.state'] as memoryState,
        Attributes['system.filesystem.state'] as filesystemState,
        Attributes['network.io.direction'] as networkDirection,
        Attributes['network.interface.name'] as networkInterface
      FROM metrics_gauge
      WHERE ResourceAttributes['cicd.pipeline.run.id'] = {runId:String}
        AND ${JOB_SAMPLE} = {jobId:String}
        AND MetricName IN ('system.cpu.utilization', 'system.memory.utilization', 'system.filesystem.utilization')

      UNION ALL

      SELECT
        MetricName as metricName,
        toUnixTimestamp(TimeUnix) * 1000 as timestamp,
        Value as value,
        '' as cpuLogicalNumber,
        Attributes['system.memory.state'] as memoryState,
        Attributes['system.filesystem.state'] as filesystemState,
        Attributes['network.io.direction'] as networkDirection,
        Attributes['network.interface.name'] as networkInterface
      FROM metrics_sum
      WHERE ResourceAttributes['cicd.pipeline.run.id'] = {runId:String}
        AND ${JOB_SAMPLE} = {jobId:String}
        AND MetricName IN ('system.memory.limit', 'system.memory.usage', 'system.filesystem.limit', 'system.filesystem.usage', 'system.network.io')

      ORDER BY timestamp
    `;

      const metricRows = await clickhouse.query<RawMetricRow>(metricsSql, {
        runId: ids.runId,
        jobId,
      });

      if (metricRows.length === 0) return null;

      const points = aggregatePoints(metricRows);
      const summary = deriveSummary(points);
      const sampleIntervalSeconds = deriveSampleInterval(points);

      return { points, summary, sampleIntervalSeconds };
    },
  );

const share = (peak: number, limit: number) => (limit > 0 ? Math.min(1, peak / limit) : null);

interface JobPeakRow {
  /** Highest average load over the runner's cores at one sample. */
  cpu: number | null;
  /** How many cores the runner reported. */
  cores: number | null;
  memory: number | null;
  memoryLimit: number | null;
  disk: number | null;
}

/**
 * Peak CPU, memory and disk for each job whose samples match `where`, keyed by
 * job id. Only jobs that ran the Everr action have samples; the others are
 * missing from the result.
 */
async function jobPeaks(
  clickhouse: { query: ClickhouseQuery },
  where: string,
  params: Record<string, unknown>,
) {
  const [cpuRows, sumRows] = await Promise.all([
    clickhouse.query<{ jobId: string; cpu: number; cores: string }>(
      `SELECT jobId, max(load) AS cpu, max(cores) AS cores
        FROM (
          SELECT ${JOB_SAMPLE} AS jobId, avg(Value) AS load,
            uniqExact(Attributes['cpu.logical_number']) AS cores
          FROM metrics_gauge
          WHERE MetricName = 'system.cpu.utilization' AND ${where}
          GROUP BY jobId, TimeUnix
        )
        GROUP BY jobId`,
      params,
    ),
    clickhouse.query<{
      jobId: string;
      memoryPeak: number;
      memoryLimit: number;
      diskPeak: number;
      diskLimit: number;
    }>(
      `SELECT
          ${JOB_SAMPLE} AS jobId,
          maxIf(Value, MetricName = 'system.memory.usage' AND Attributes['system.memory.state'] = 'used') AS memoryPeak,
          maxIf(Value, MetricName = 'system.memory.limit') AS memoryLimit,
          maxIf(Value, MetricName = 'system.filesystem.usage' AND Attributes['system.filesystem.state'] = 'used') AS diskPeak,
          maxIf(Value, MetricName = 'system.filesystem.limit') AS diskLimit
        FROM metrics_sum
        WHERE MetricName IN ('system.memory.usage', 'system.memory.limit', 'system.filesystem.usage', 'system.filesystem.limit')
          AND ${where}
        GROUP BY jobId`,
      params,
    ),
  ]);

  const peaks = new Map<string, JobPeakRow>();
  const peakFor = (jobId: string) => {
    let peak = peaks.get(jobId);
    if (!peak) {
      peak = { cpu: null, cores: null, memory: null, memoryLimit: null, disk: null };
      peaks.set(jobId, peak);
    }
    return peak;
  };
  for (const row of cpuRows) {
    const peak = peakFor(row.jobId);
    peak.cpu = Math.min(1, Number(row.cpu));
    peak.cores = Number(row.cores) || null;
  }
  for (const row of sumRows) {
    const peak = peakFor(row.jobId);
    peak.memory = share(Number(row.memoryPeak), Number(row.memoryLimit));
    peak.memoryLimit = Number(row.memoryLimit) || null;
    peak.disk = share(Number(row.diskPeak), Number(row.diskLimit));
  }
  return peaks;
}

/** Peak CPU, memory and disk for each job of a run, keyed by job id. */
export const getRunResourcePeaks = createAuthenticatedServerFn({ method: "GET" })
  .validator(z.object({ runId: z.string() }))
  .handler(
    async ({
      data: { runId },
      context: { clickhouse },
    }): Promise<Record<string, JobResourcePeak>> => {
      const peaks = await jobPeaks(
        clickhouse,
        "ResourceAttributes['cicd.pipeline.run.id'] = {runId:String}",
        { runId },
      );
      return Object.fromEntries(
        [...peaks].map(([jobId, { cpu, memory, disk }]) => [jobId, { cpu, memory, disk }]),
      );
    },
  );

function spread(values: number[]): PeakSpread | null {
  if (values.length === 0) return null;
  return { median: median(values) ?? 0, max: Math.max(...values) };
}

/**
 * For each job of a workflow, its runner and the spread of its peak CPU,
 * memory and disk use across its runs in the range. Only runs of jobs that ran
 * the Everr action have samples; a job without any is still listed.
 */
export const getWorkflowJobResources = createAuthenticatedServerFn({ method: "GET" })
  .validator(WorkflowScopeSchema)
  .handler(async ({ data, context: { clickhouse } }) => {
    const params = scopeParams(data);
    const jobs = await clickhouse.query<{
      jobId: string;
      name: string;
      startMs: string;
      labels: string;
    }>(
      `SELECT jobId, name, startMs, labels FROM (${jobRunsSql(scopeConditions(data))})
        WHERE ${RAN}`,
      params,
    );
    const peaks =
      jobs.length === 0
        ? new Map<string, JobPeakRow>()
        : await jobPeaks(
            clickhouse,
            `${JOB_SAMPLE} IN {jobIds:Array(String)} AND TimeUnix >= toDateTime64({from:String}, 3)`,
            { jobIds: [...new Set(jobs.map((job) => job.jobId))], from: params.from },
          );

    const byName = new Map<string, { jobId: string; startMs: number; labels: string }[]>();
    for (const job of jobs) {
      const runs = byName.get(job.name) ?? [];
      runs.push({ jobId: job.jobId, startMs: Number(job.startMs), labels: job.labels });
      byName.set(job.name, runs);
    }

    return [...byName]
      .map(([jobName, runs]): JobResources => {
        const measured = runs
          .filter((run) => peaks.has(run.jobId))
          .sort((a, b) => a.startMs - b.startMs);
        const latestRun = measured.at(-1);
        const latest = latestRun && peaks.get(latestRun.jobId);
        const labels = runs.reduce((a, b) => (b.startMs > a.startMs ? b : a)).labels;
        const values = (pick: (peak: JobPeakRow) => number | null) =>
          measured.flatMap((run) => {
            const peak = peaks.get(run.jobId);
            const value = peak ? pick(peak) : null;
            return value === null ? [] : [value];
          });
        return {
          jobName,
          runs: runs.length,
          measured: measured.length,
          runner: getRunnerPricing(labels)?.tier ?? "",
          labels,
          cores: latest?.cores ?? null,
          memoryBytes: latest?.memoryLimit ?? null,
          cpu: spread(values((peak) => peak.cpu)),
          memory: spread(values((peak) => peak.memory)),
          disk: spread(values((peak) => peak.disk)),
        };
      })
      .sort((a, b) => b.measured - a.measured || a.jobName.localeCompare(b.jobName));
  });
