import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

vi.mock("#app/lib/clickhouse.ts", () => ({
  query: vi.fn(),
  querySqlApi: vi.fn(),
}));

import { query } from "#app/lib/clickhouse.ts";
import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";
import { getRunDetails, getRunJobs } from "./runs/server";
import { getRunFilterOptions, getRunsHistogram, getRunsList, searchRuns } from "./runs-list/server";

let store: MigratedChdbStore;

const quote = (value: unknown) => `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const timeRange = { from: "2026-06-05T00:00:00.000Z", to: "2026-06-06T00:00:00.000Z" };

type RootSpan = {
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

function insertSpans(spans: Record<string, unknown>[]) {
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
}

function rootSpan(run: RootSpan) {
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

function jobSpan(traceId: string, jobId: string, name: string, result: string, start: string) {
  return {
    TraceId: traceId,
    SpanId: `${traceId}-${jobId}`,
    ParentSpanId: `${traceId}-root`,
    Timestamp: start,
    Duration: 30e9,
    StatusMessage: result,
    ResourceAttributes: {
      "cicd.pipeline.run.id": traceId.replace("trace-", ""),
      "cicd.pipeline.name": "CI",
      "cicd.pipeline.task.run.id": jobId,
      "cicd.pipeline.task.name": name,
      "cicd.pipeline.task.run.result": result,
      "vcs.repository.name": "acme/web",
      "vcs.ref.head.name": "main",
    },
  };
}

beforeAll(() => {
  store = openMigratedChdbStore("everr-runs-");
  // Production ClickHouse runs in UTC; read the fixtures' times the same way.
  store.run("SET session_timezone = 'UTC'");
  vi.mocked(query).mockImplementation(async (sql, _organizationId, params = {}) => {
    for (const [key, value] of Object.entries(params)) {
      const literal = Array.isArray(value) ? `[${value.map(quote).join(", ")}]` : String(value);
      store.run(`SET param_${key} = ${quote(literal)}`);
    }
    const out = store.run(sql);
    return out ? out.split("\n").map((line) => JSON.parse(line)) : [];
  });

  const ci = rootSpan({
    traceId: "trace-100",
    start: "2026-06-05 12:00:00",
    durationSeconds: 120,
    runId: "100",
    result: "success",
    repo: "acme/web",
    branch: "main",
    workflow: "CI",
    extra: {
      "everr.github.workflow_run.triggering_actor.login": "alice",
      "everr.github.workflow_run.actor.login": "bob",
      "everr.git.head_commit.message": "fix the build",
      "everr.github.workflow_run.display_title": "Fix the build",
      "everr.git.pull_requests.url":
        "https://github.com/acme/web/pull/1;https://github.com/acme/web/pull/2",
    },
  });

  insertSpans([
    ci,
    // A redelivered webhook writes the same root span again.
    ci,
    jobSpan("trace-100", "1001", "build", "success", "2026-06-05 12:00:10"),
    jobSpan("trace-100", "1002", "test", "success", "2026-06-05 12:00:20"),
    rootSpan({
      traceId: "trace-200",
      start: "2026-06-05 13:00:00",
      durationSeconds: 60,
      runId: "200",
      result: "failure",
      repo: "acme/api",
      branch: "feature",
      workflow: "Deploy",
      extra: {
        "everr.github.workflow_run.actor.login": "carol",
        "everr.github.workflow_run.display_title": "Ship it",
      },
    }),
    jobSpan("trace-200", "2001", "deploy", "failure", "2026-06-05 13:00:05"),
    rootSpan({
      traceId: "trace-300",
      start: "2026-06-05 11:00:00",
      durationSeconds: 5,
      runId: "300",
      result: "skip",
      repo: "acme/web",
      branch: "main",
      workflow: "Lint",
    }),
    // Outside the range.
    rootSpan({
      traceId: "trace-400",
      start: "2026-06-04 12:00:00",
      durationSeconds: 60,
      runId: "400",
      result: "success",
      repo: "acme/old",
      branch: "main",
      workflow: "CI",
    }),
    // Still running: a finished job, but no root span yet.
    jobSpan("trace-500", "5001", "build", "success", "2026-06-05 14:00:00"),
  ]);
});

afterAll(() => {
  store?.close();
});

describe("getRunsList", () => {
  it("lists each finished run in the range once, newest first", async () => {
    const result = await getRunsList({ data: { timeRange } });

    expect(result.totalCount).toBe(3);
    expect(result.runs.map((run) => run.traceId)).toEqual(["trace-200", "trace-100", "trace-300"]);
    expect(result.runs[1]).toEqual({
      traceId: "trace-100",
      runId: "100",
      runAttempt: 1,
      workflowName: "CI",
      repo: "acme/web",
      branch: "main",
      conclusion: "success",
      duration: 120_000,
      timestamp: "2026-06-05T12:02:00.000Z",
      sender: "alice",
      displayTitle: "fix the build",
      headSha: "100-sha",
    });
  });

  it("falls back to the actor and the run title, and gives skipped runs no duration", async () => {
    const { runs } = await getRunsList({ data: { timeRange } });

    expect(runs[0]).toMatchObject({ sender: "carol", displayTitle: "Ship it" });
    expect(runs[2]).toMatchObject({ conclusion: "skip", duration: 0 });
  });

  it("applies filters, limit and offset", async () => {
    const byRepo = await getRunsList({ data: { timeRange, repos: ["acme/web"] } });
    expect(byRepo.runs.map((run) => run.traceId)).toEqual(["trace-100", "trace-300"]);

    const failures = await getRunsList({ data: { timeRange, conclusions: ["failure"] } });
    expect(failures.runs.map((run) => run.traceId)).toEqual(["trace-200"]);

    const byRunId = await getRunsList({ data: { timeRange, runId: "300" } });
    expect(byRunId.runs.map((run) => run.traceId)).toEqual(["trace-300"]);

    const page = await getRunsList({
      data: { timeRange, limit: 1, offset: 1, includeTotalCount: false },
    });
    expect(page.runs.map((run) => run.traceId)).toEqual(["trace-100"]);
    expect(page.totalCount).toBeUndefined();
  });
});

describe("getRunsHistogram", () => {
  it("buckets finished runs by start time and conclusion", async () => {
    const buckets = await getRunsHistogram({ data: { timeRange, histogramBuckets: 24 } });

    expect(buckets).toHaveLength(25);
    const nonEmpty = buckets.filter((bucket) => bucket.total > 0);
    expect(nonEmpty).toEqual([
      expect.objectContaining({ timestamp: "2026-06-05T11:00:00.000Z", total: 1, other: 1 }),
      expect.objectContaining({ timestamp: "2026-06-05T12:00:00.000Z", total: 1, success: 1 }),
      expect.objectContaining({ timestamp: "2026-06-05T13:00:00.000Z", total: 1, failure: 1 }),
    ]);
  });
});

describe("getRunFilterOptions", () => {
  it("lists the repos, branches and workflows of finished runs in the range", async () => {
    expect(await getRunFilterOptions({ data: { timeRange } })).toEqual({
      repos: ["acme/api", "acme/web"],
      branches: ["feature", "main"],
      workflowNames: ["CI", "Deploy", "Lint"],
    });
  });
});

describe("getRunDetails", () => {
  it("reads the run header from its root span", async () => {
    expect(await getRunDetails({ data: "trace-100" })).toEqual({
      traceId: "trace-100",
      runId: "100",
      runAttempt: 1,
      repo: "acme/web",
      branch: "main",
      conclusion: "success",
      workflowName: "CI",
      timestamp: "2026-06-05T12:02:00.000Z",
      htmlUrl: "https://github.com/acme/web/actions/runs/100",
      pullRequestUrls: ["https://github.com/acme/web/pull/1", "https://github.com/acme/web/pull/2"],
    });
  });

  it("returns nothing for a run that hasn't finished", async () => {
    expect(await getRunDetails({ data: "trace-500" })).toBeNull();
  });
});

describe("getRunJobs", () => {
  it("lists the run's jobs in start order", async () => {
    const jobs = await getRunJobs({ data: "trace-100" });
    expect(jobs.map((job) => [job.jobId, job.name, job.conclusion])).toEqual([
      ["1001", "build", "success"],
      ["1002", "test", "success"],
    ]);
  });
});

describe("searchRuns", () => {
  it("finds recent finished runs by workflow name or run id", async () => {
    // Search looks back from ClickHouse's own clock, so this run is recent.
    const start = new Date(Date.now() - 60 * 60 * 1000);
    const recent = rootSpan({
      traceId: "trace-600",
      start: start.toISOString().replace("T", " ").replace("Z", ""),
      durationSeconds: 90,
      runId: "600",
      result: "success",
      repo: "acme/web",
      branch: "main",
      workflow: "Nightly Release",
    });
    insertSpans([recent, recent]);

    const expected = {
      traceId: "trace-600",
      runId: "600",
      workflowName: "Nightly Release",
      repo: "acme/web",
      branch: "main",
      conclusion: "success",
      timestamp: new Date(start.getTime() + 90_000).toISOString(),
    };
    expect(await searchRuns({ data: { query: "nightly" } })).toEqual([expected]);
    expect(await searchRuns({ data: { query: "600" } })).toEqual([expected]);
  });
});
