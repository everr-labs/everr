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
import { getAllJobsSteps, getRunDetails, getRunJobs } from "./runs/server";
import { getRunsHistogram, searchRuns } from "./runs-list/server";

let store: CiRunsStore;

const timeRange = { from: "2026-06-05T00:00:00.000Z", to: "2026-06-06T00:00:00.000Z" };

beforeAll(() => {
  store = openCiRunsStore("everr-runs-");
  vi.mocked(query).mockImplementation(store.query as typeof query);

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
      "everr.git.head_commit.message": "fix the build\n\nThe body of the commit message.",
      "everr.github.workflow_run.display_title": "Fix the build",
      "everr.git.pull_requests.url":
        "https://github.com/acme/web/pull/1;https://github.com/acme/web/pull/2",
    },
  });

  const deploy = {
    traceId: "trace-200",
    jobId: "2001",
    name: "deploy",
    result: "failure",
    start: "2026-06-05 13:00:05",
  };
  store.insertSpans([
    ci,
    // A redelivered webhook writes the same root span again.
    ci,
    jobSpan({
      traceId: "trace-100",
      jobId: "1001",
      name: "build",
      result: "success",
      start: "2026-06-05 12:00:10",
      queuedSeconds: 8,
    }),
    jobSpan({
      traceId: "trace-100",
      jobId: "1002",
      name: "test",
      result: "success",
      start: "2026-06-05 12:00:20",
    }),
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
    jobSpan(deploy),
    stepSpan(deploy, { number: 1, name: "Checkout", result: "success", durationSeconds: 5 }),
    stepSpan(deploy, { number: 2, name: "Deploy", result: "failure", durationSeconds: 40 }),
    // A redelivered webhook writes the same step again.
    stepSpan(deploy, { number: 2, name: "Deploy", result: "failure", durationSeconds: 40 }),
    stepSpan(deploy, { number: 3, name: "Notify", result: "skipped", durationSeconds: 0 }),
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
    jobSpan({
      traceId: "trace-500",
      jobId: "5001",
      name: "build",
      result: "success",
      start: "2026-06-05 14:00:00",
    }),
  ]);
});

afterAll(() => {
  store?.close();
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
      timestamp: "2026-06-05T12:00:00.000Z",
      startMs: Date.parse("2026-06-05T12:00:00Z"),
      durationMs: 120_000,
      headSha: "100-sha",
      title: "fix the build",
      sender: "alice",
      htmlUrl: "https://github.com/acme/web/actions/runs/100",
      pullRequestUrls: ["https://github.com/acme/web/pull/1", "https://github.com/acme/web/pull/2"],
    });
  });

  it("returns nothing for a run that hasn't finished", async () => {
    expect(await getRunDetails({ data: "trace-500" })).toBeNull();
  });
});

describe("getRunJobs", () => {
  it("lists the run's jobs in start order, with when they started and how long they queued", async () => {
    const jobs = await getRunJobs({ data: "trace-100" });
    expect(
      jobs.map((job) => [
        job.jobId,
        job.name,
        job.conclusion,
        job.startMs,
        job.durationMs,
        job.queuedMs,
      ]),
    ).toEqual([
      ["1001", "build", "success", Date.parse("2026-06-05T12:00:10Z"), 30_000, 8_000],
      ["1002", "test", "success", Date.parse("2026-06-05T12:00:20Z"), 30_000, undefined],
    ]);
  });
});

describe("a run's steps", () => {
  it("names the first step GitHub marked as failed in each job", async () => {
    const [deployJob] = await getRunJobs({ data: "trace-200" });
    expect(deployJob).toMatchObject({ jobId: "2001", firstFailingStep: 2 });
    const jobs = await getRunJobs({ data: "trace-100" });
    expect(jobs.map((job) => job.firstFailingStep)).toEqual([undefined, undefined]);
  });

  it("lists each job's steps in order, once each, with their times", async () => {
    const steps = await getAllJobsSteps({ data: { traceId: "trace-200", jobIds: ["2001"] } });
    const start = Date.parse("2026-06-05T13:00:05Z");
    expect(steps).toEqual({
      "2001": [
        {
          stepNumber: "1",
          name: "Checkout",
          conclusion: "success",
          durationMs: 5_000,
          startTime: start,
          endTime: start + 5_000,
        },
        {
          stepNumber: "2",
          name: "Deploy",
          conclusion: "failure",
          durationMs: 40_000,
          startTime: start,
          endTime: start + 40_000,
        },
        {
          stepNumber: "3",
          name: "Notify",
          conclusion: "skipped",
          durationMs: 0,
          startTime: start,
          endTime: start,
        },
      ],
    });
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
    store.insertSpans([recent, recent]);

    const expected = {
      traceId: "trace-600",
      runId: "600",
      workflowName: "Nightly Release",
      repo: "acme/web",
      branch: "main",
      conclusion: "success",
      timestamp: start.toISOString(),
    };
    expect(await searchRuns({ data: { query: "nightly" } })).toEqual([expected]);
    expect(await searchRuns({ data: { query: "600" } })).toEqual([expected]);
  });
});
