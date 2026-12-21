import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

vi.mock("#app/lib/clickhouse.ts", () => ({
  query: vi.fn(),
  querySqlApi: vi.fn(),
}));

import { query } from "#app/lib/clickhouse.ts";
import {
  type CiRunsStore,
  jobSpan,
  openCiRunsStore,
  rootSpan,
  stepSpan,
} from "#app/testing/ci-runs-store.ts";
import {
  getActiveBranches,
  getRepoDurationTrend,
  getRepoRecentRuns,
  getRepoStats,
  getRepoSuccessRateTrend,
} from "./repo-detail/server";
import { getWorkflowBranches, getWorkflowRuns, getWorkflowRunTimelines } from "./workflows/server";

let store: CiRunsStore;

const timeRange = { from: "2026-06-05T00:00:00.000Z", to: "2026-06-06T00:00:00.000Z" };
const repoInput = { timeRange, repo: "acme/web" };
const workflowInput = { timeRange, repo: "acme/web", workflowName: "CI" };
const LABELS = "ubuntu-latest";

beforeAll(() => {
  store = openCiRunsStore("everr-ci-pages-");
  vi.mocked(query).mockImplementation(store.query as typeof query);

  const run = (fixture: Omit<Parameters<typeof rootSpan>[0], "repo">) =>
    rootSpan({ repo: "acme/web", ...fixture });
  const failedTest = {
    traceId: "trace-2",
    jobId: "21",
    name: "test",
    result: "failure",
    start: "2026-06-05 12:00:10",
    durationSeconds: 200,
    branch: "feature",
    labels: LABELS,
  };

  store.insertSpans([
    // Succeeded, but its last job was skipped on purpose (a deploy that only
    // runs elsewhere). Guessing from the last job called this run skipped.
    run({
      traceId: "trace-1",
      runId: "1",
      start: "2026-06-05 10:00:00",
      durationSeconds: 600,
      result: "success",
      branch: "main",
      workflow: "CI",
    }),
    jobSpan({
      traceId: "trace-1",
      jobId: "11",
      name: "build",
      result: "success",
      start: "2026-06-05 10:00:10",
      durationSeconds: 100,
      labels: LABELS,
    }),
    jobSpan({
      traceId: "trace-1",
      jobId: "12",
      name: "deploy",
      result: "skip",
      start: "2026-06-05 10:08:00",
      durationSeconds: 0,
      labels: LABELS,
    }),
    run({
      traceId: "trace-2",
      runId: "2",
      start: "2026-06-05 12:00:00",
      durationSeconds: 300,
      result: "failure",
      branch: "feature",
      workflow: "CI",
    }),
    jobSpan(failedTest),
    stepSpan(failedTest, { number: 1, name: "Checkout", result: "success" }),
    stepSpan(failedTest, { number: 3, name: "Run tests", result: "failure" }),
    jobSpan({
      traceId: "trace-2",
      jobId: "22",
      name: "notify",
      result: "skip",
      start: "2026-06-05 12:04:00",
      durationSeconds: 0,
      branch: "feature",
      labels: LABELS,
    }),
    // Skipped as a whole: counts as a run, has no duration.
    run({
      traceId: "trace-3",
      runId: "3",
      start: "2026-06-05 14:00:00",
      durationSeconds: 1,
      result: "skip",
      branch: "main",
      workflow: "CI",
    }),
    // Another workflow in the same repository.
    run({
      traceId: "trace-4",
      runId: "4",
      start: "2026-06-05 15:00:00",
      durationSeconds: 60,
      result: "success",
      branch: "main",
      workflow: "Docs",
    }),
    // The second attempt of run 1: its own trace, its own jobs and cost.
    run({
      traceId: "trace-7",
      runId: "1",
      start: "2026-06-05 16:00:00",
      durationSeconds: 400,
      result: "success",
      branch: "main",
      workflow: "CI",
      extra: { "everr.github.workflow_run.run_attempt": "2" },
    }),
    jobSpan({
      traceId: "trace-7",
      jobId: "71",
      name: "build",
      result: "success",
      start: "2026-06-05 16:00:10",
      durationSeconds: 300,
      labels: LABELS,
    }),
    // Another repository.
    rootSpan({
      traceId: "trace-5",
      runId: "5",
      start: "2026-06-05 11:00:00",
      durationSeconds: 60,
      result: "failure",
      repo: "acme/api",
      branch: "main",
      workflow: "CI",
    }),
    // Still running: a finished job, no root span yet.
    jobSpan({
      traceId: "trace-6",
      jobId: "61",
      name: "build",
      result: "success",
      start: "2026-06-05 17:00:00",
      labels: LABELS,
    }),
  ]);
});

afterAll(() => {
  store?.close();
});

describe("repository pages", () => {
  it("counts the repository's finished runs and averages the ones that ran", async () => {
    expect(await getRepoStats({ data: repoInput })).toEqual({
      totalRuns: 5,
      successRate: 60,
      avgDuration: (600_000 + 300_000 + 60_000 + 400_000) / 4,
    });
  });

  it("trends the success rate by the day runs started", async () => {
    const trend = await getRepoSuccessRateTrend({ data: repoInput });
    expect(trend.find((point) => point.date === "2026-06-05")).toEqual({
      date: "2026-06-05",
      successRate: 60,
      totalRuns: 5,
      successCount: 3,
      failureCount: 1,
    });
  });

  it("trends run wall-clock time, leaving skipped runs out", async () => {
    const trend = await getRepoDurationTrend({ data: repoInput });
    const day = trend.find((point) => point.date === "2026-06-05");
    expect(day?.p50Duration).toBeGreaterThanOrEqual(300_000);
    expect(day?.p50Duration).toBeLessThanOrEqual(400_000);
    expect(day?.p95Duration).toBeLessThanOrEqual(600_000);
  });

  it("lists recent runs with each run's own result", async () => {
    const runs = await getRepoRecentRuns({ data: repoInput });
    expect(runs.map((run) => [run.traceId, run.conclusion])).toEqual([
      ["trace-7", "success"],
      ["trace-4", "success"],
      ["trace-3", "skip"],
      ["trace-2", "failure"],
      ["trace-1", "success"],
    ]);
    // When the run started, as every runs page shows it.
    expect(runs[4]?.timestamp).toBe("2026-06-05T10:00:00.000Z");
  });

  it("gives each branch its latest run's result and its success rate", async () => {
    const branches = await getActiveBranches({ data: repoInput });
    expect(
      branches.map((branch) => [
        branch.branch,
        branch.latestTraceId,
        branch.latestConclusion,
        branch.totalRuns,
        branch.successRate,
      ]),
    ).toEqual([
      ["main", "trace-7", "success", 4, 75],
      ["feature", "trace-2", "failure", 1, 0],
    ]);
  });
});

describe("workflow pages", () => {
  it("draws timelines for runs that ran, spanning the whole run", async () => {
    const timelines = await getWorkflowRunTimelines({ data: workflowInput });
    expect(timelines.map((run) => [run.traceId, run.conclusion, run.jobs.length])).toEqual([
      ["trace-7", "success", 1],
      ["trace-2", "failure", 2],
      ["trace-1", "success", 2],
    ]);
    expect(timelines[2]).toMatchObject({
      startMs: Date.parse("2026-06-05T10:00:00Z"),
      wallClockMs: 600_000,
      timestamp: "2026-06-05T10:00:00.000Z",
    });
  });
});

describe("a workflow's Runs tab", () => {
  it("lists its runs newest first, each attempt on its own, with its branch and duration", async () => {
    const runs = await getWorkflowRuns({ data: workflowInput });
    expect(
      runs.map((run) => [
        run.traceId,
        run.runId,
        run.runAttempt,
        run.conclusion,
        run.branch,
        run.durationMs,
      ]),
    ).toEqual([
      ["trace-7", "1", 2, "success", "main", 400_000],
      // A skipped run took no time.
      ["trace-3", "3", 1, "skip", "main", 0],
      ["trace-2", "2", 1, "failure", "feature", 300_000],
      ["trace-1", "1", 1, "success", "main", 600_000],
    ]);
  });

  it("says where each failed run failed: its first failed job and the step marked as failed", async () => {
    const runs = await getWorkflowRuns({ data: workflowInput });
    expect(runs.find((run) => run.traceId === "trace-2")?.failedAt).toEqual({
      jobId: "21",
      jobName: "test",
      stepNumber: "3",
      stepName: "Run tests",
    });
    expect(runs.filter((run) => run.failedAt).map((run) => run.traceId)).toEqual(["trace-2"]);
  });

  it("filters the runs by result and branch", async () => {
    const traces = async (filter: { branch?: string; conclusion?: "success" | "failure" }) =>
      (await getWorkflowRuns({ data: { ...workflowInput, ...filter } })).map((run) => run.traceId);
    expect(await traces({ conclusion: "failure" })).toEqual(["trace-2"]);
    expect(await traces({ branch: "main" })).toEqual(["trace-7", "trace-3", "trace-1"]);
    expect(await traces({ branch: "main", conclusion: "success" })).toEqual(["trace-7", "trace-1"]);
    expect(await traces({ branch: "main", conclusion: "failure" })).toEqual([]);
  });

  it("offers the branches the workflow ran on, most runs first", async () => {
    expect(await getWorkflowBranches({ data: workflowInput })).toEqual(["main", "feature"]);
  });
});
