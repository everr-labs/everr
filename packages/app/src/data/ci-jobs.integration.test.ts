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
import { getFailureGroups, getJobHistogram, getJobRecentRuns } from "./jobs/server";

let store: CiRunsStore;

const timeRange = { from: "2026-06-05T00:00:00.000Z", to: "2026-06-06T00:00:00.000Z" };
const workflow = { timeRange, repo: "acme/web", workflowName: "CI" };

/**
 * A CI run at `hour`. Its `test` job's step 3 is Install and step 4 Run tests;
 * `failedStep` is the one GitHub marked as failed, if any. `lint` runs when given.
 */
function ciRun(
  n: number,
  hour: string,
  test: { result: string; failedStep?: 3 | 4; queuedSeconds?: number },
  options: { branch?: string; lint?: boolean } = {},
) {
  const traceId = `trace-${n}`;
  const branch = options.branch ?? "main";
  const start = `2026-06-05 ${hour}:00:05`;
  const testJob = {
    traceId,
    jobId: `${n}1`,
    name: "test",
    result: test.result,
    start,
    durationSeconds: 60,
    branch,
    queuedSeconds: test.queuedSeconds ?? 5,
  };
  const stepResult = (number: 3 | 4) =>
    test.failedStep === number
      ? "failure"
      : test.failedStep && number > test.failedStep
        ? "skip"
        : "success";
  store.insertSpans([
    rootSpan({
      traceId,
      runId: String(n),
      start: `2026-06-05 ${hour}:00:00`,
      durationSeconds: 90,
      result: test.result,
      repo: "acme/web",
      branch,
      workflow: "CI",
    }),
    jobSpan(testJob),
    stepSpan(testJob, { number: 3, name: "Install", result: stepResult(3) }),
    stepSpan(testJob, { number: 4, name: "Run tests", result: stepResult(4) }),
    ...(options.lint
      ? [
          jobSpan({
            traceId,
            jobId: `${n}2`,
            name: "lint",
            result: "success",
            start,
            durationSeconds: 30,
            branch,
          }),
        ]
      : []),
  ]);
}

beforeAll(() => {
  store = openCiRunsStore("everr-ci-jobs-");
  vi.mocked(query).mockImplementation(store.query as typeof query);
  ciRun(1, "08", { result: "failure", failedStep: 4 }, { lint: true });
  ciRun(2, "09", { result: "failure", failedStep: 4 }, { lint: true });
  ciRun(3, "10", { result: "failure", failedStep: 3 }, { lint: true });
  ciRun(4, "11", { result: "success", queuedSeconds: 120 }, { lint: true });
  // Failed with no step marked as failed, as when the runner is lost.
  ciRun(5, "12", { result: "failure" }, { branch: "feature" });
});

afterAll(() => store.close());

describe("getFailureGroups", () => {
  it("groups failures by job and the step GitHub marked as failed", async () => {
    const groups = await getFailureGroups({ data: workflow });
    expect(
      groups.map((group) => [group.jobName, group.stepName, group.count, group.branches]),
    ).toEqual([
      ["test", "Run tests", 2, ["main"]],
      ["test", undefined, 1, ["feature"]],
      ["test", "Install", 1, ["main"]],
    ]);
    expect(groups[0]).toMatchObject({
      firstSeenMs: Date.parse("2026-06-05T08:00:05Z"),
      lastSeenMs: Date.parse("2026-06-05T09:00:05Z"),
      latest: { traceId: "trace-2", jobId: "21", runId: "2", stepNumber: "4" },
    });
  });
});

describe("getJobHistogram", () => {
  it("stacks one job's results over time, like the runs histogram", async () => {
    const buckets = await getJobHistogram({
      data: { ...workflow, jobName: "test", histogramBuckets: 24, utcOffsetMinutes: 0 },
    });
    const busy = buckets.filter((bucket) => bucket.total > 0);
    expect(busy.map((b) => [b.timestamp, b.success, b.failure])).toEqual([
      ["2026-06-05T08:00:00.000Z", 0, 1],
      ["2026-06-05T09:00:00.000Z", 0, 1],
      ["2026-06-05T10:00:00.000Z", 0, 1],
      ["2026-06-05T11:00:00.000Z", 1, 0],
      ["2026-06-05T12:00:00.000Z", 0, 1],
    ]);
  });
});

describe("getJobRecentRuns", () => {
  it("lists the job's latest runs, newest first, with the step each failed one failed at", async () => {
    const runs = await getJobRecentRuns({ data: { ...workflow, jobName: "test" } });
    expect(
      runs.map((run) => [run.runId, run.branch, run.conclusion, run.queuedMs, run.failingStep]),
    ).toEqual([
      ["5", "feature", "failure", 5_000, undefined],
      ["4", "main", "success", 120_000, undefined],
      ["3", "main", "failure", 5_000, { number: "3", name: "Install" }],
      ["2", "main", "failure", 5_000, { number: "4", name: "Run tests" }],
      ["1", "main", "failure", 5_000, { number: "4", name: "Run tests" }],
    ]);
  });
});
