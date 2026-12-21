import { type MigratedChdbStore, openMigratedChdbStore } from "./chdb-migrated-store";

const quote = (value: unknown) => `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export interface CiRunsStore {
  /** Runs a query the way `#app/lib/clickhouse.ts`'s `query` does. */
  query(sql: string, organizationId: string, params?: Record<string, unknown>): Promise<unknown[]>;
  insertSpans(spans: Record<string, unknown>[]): void;
  /** Resource usage samples, as the collector writes them from the Everr action. */
  insertMetrics(table: "metrics_gauge" | "metrics_sum", points: Record<string, unknown>[]): void;
  close(): void;
}

/**
 * A chDB store with the app's schema, for tests of the CI run queries. Route
 * the mocked `query` of `#app/lib/clickhouse.ts` to its `query`.
 */
export function openCiRunsStore(prefix: string): CiRunsStore {
  const store: MigratedChdbStore = openMigratedChdbStore(prefix);
  // Production ClickHouse runs in UTC; read the fixtures' times the same way.
  store.run("SET session_timezone = 'UTC'");

  return {
    async query(sql, _organizationId, params = {}) {
      for (const [key, value] of Object.entries(params)) {
        const literal = Array.isArray(value) ? `[${value.map(quote).join(", ")}]` : String(value);
        store.run(`SET param_${key} = ${quote(literal)}`);
      }
      const out = store.run(sql);
      return out ? out.split("\n").map((line) => JSON.parse(line)) : [];
    },
    insertSpans(spans) {
      const rows = spans.map((span) => {
        const resource = span.ResourceAttributes as Record<string, string>;
        const attributes = (span.SpanAttributes ?? {}) as Record<string, string>;
        return JSON.stringify({
          ServiceName: "github-actions",
          SpanName: "span",
          ...span,
          ResourceAttributes: { "everr.retention.days": "14", ...resource },
          ResourceAttributesKeys: Object.keys(resource),
          SpanAttributes: attributes,
          SpanAttributesKeys: Object.keys(attributes),
        });
      });
      store.run(`INSERT INTO otel.otel_traces FORMAT JSONEachRow\n${rows.join("\n")}`);
    },
    insertMetrics(table, points) {
      const rows = points.map((point) =>
        JSON.stringify({
          ServiceName: "github-actions",
          MetricUnit: "",
          MetricDescription: "",
          AggregationTemporality: 2,
          ...point,
          ResourceAttributes: {
            "everr.retention.days": "14",
            ...(point.ResourceAttributes as object),
          },
        }),
      );
      store.run(`INSERT INTO ${table} FORMAT JSONEachRow\n${rows.join("\n")}`);
    },
    close() {
      store.close();
    },
  };
}

export type RootSpanFixture = {
  traceId: string;
  start: string;
  durationSeconds: number;
  runId: string;
  result: string;
  repo: string;
  branch: string;
  workflow: string;
  extra?: Record<string, string>;
};

/** The span the collector writes when a workflow run finishes. */
export function rootSpan(run: RootSpanFixture) {
  return {
    TraceId: run.traceId,
    SpanId: `${run.traceId}-root`,
    ParentSpanId: "",
    Timestamp: run.start,
    Duration: run.durationSeconds * 1e9,
    StatusMessage: run.result,
    ResourceAttributes: {
      "cicd.pipeline.run.id": run.runId,
      "cicd.pipeline.name": run.workflow,
      "cicd.pipeline.result": run.result,
      "vcs.repository.name": run.repo,
      "vcs.ref.head.name": run.branch,
      "vcs.ref.head.revision": `${run.runId}-sha`,
      "everr.github.workflow_run.run_attempt": "1",
      "cicd.pipeline.run.url.full": `https://github.com/${run.repo}/actions/runs/${run.runId}`,
      ...run.extra,
    },
  };
}

export type JobSpanFixture = {
  traceId: string;
  jobId: string;
  name: string;
  result: string;
  start: string;
  durationSeconds?: number;
  repo?: string;
  branch?: string;
  workflow?: string;
  labels?: string;
  /** How long GitHub says it waited for a runner. */
  queuedSeconds?: number;
  extra?: Record<string, string>;
};

/** The span the collector writes when a job finishes. */
export function jobSpan(job: JobSpanFixture) {
  return {
    TraceId: job.traceId,
    SpanId: `${job.traceId}-${job.jobId}`,
    ParentSpanId: `${job.traceId}-root`,
    Timestamp: job.start,
    Duration: (job.durationSeconds ?? 30) * 1e9,
    StatusMessage: job.result,
    ResourceAttributes: {
      "cicd.pipeline.run.id": job.traceId.replace("trace-", ""),
      "cicd.pipeline.name": job.workflow ?? "CI",
      "cicd.pipeline.task.run.id": job.jobId,
      "cicd.pipeline.task.name": job.name,
      "cicd.pipeline.task.run.result": job.result,
      "vcs.repository.name": job.repo ?? "acme/web",
      "vcs.ref.head.name": job.branch ?? "main",
      ...(job.labels ? { "cicd.pipeline.worker.labels": job.labels } : {}),
      ...(job.queuedSeconds !== undefined
        ? {
            "everr.github.workflow_job.created_at": new Date(
              Date.parse(`${job.start.replace(" ", "T")}Z`) - job.queuedSeconds * 1000,
            ).toISOString(),
            "everr.github.workflow_job.started_at": `${job.start.replace(" ", "T")}Z`,
          }
        : {}),
      ...job.extra,
    },
  };
}

/** A step span of a job: `job` is the job's fixture, the step starts at its start. */
export function stepSpan(
  job: JobSpanFixture,
  step: { number: number; name: string; result: string; durationSeconds?: number },
) {
  return {
    ...jobSpan(job),
    SpanId: `${job.traceId}-${job.jobId}-${step.number}`,
    ParentSpanId: `${job.traceId}-${job.jobId}`,
    SpanName: step.name,
    Duration: (step.durationSeconds ?? 10) * 1e9,
    StatusMessage: step.result,
    SpanAttributes: { "everr.github.workflow_job_step.number": String(step.number) },
  };
}
