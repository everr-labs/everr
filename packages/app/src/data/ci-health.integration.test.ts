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
import type { AttentionItem } from "./ci-attention/schemas";
import { getCiAttention } from "./ci-attention/server";
import type { CiScope } from "./ci-scope";
import { getCiOverview, getCiStats } from "./ci-health/server";

let store: CiRunsStore;

/** The scope's attention items of one kind. */
async function attention<K extends AttentionItem["kind"]>(kind: K, scope: CiScope) {
  const { items } = await getCiAttention({ data: scope });
  return items.filter((item): item is Extract<AttentionItem, { kind: K }> => item.kind === kind);
}

/** The scope's changes, each with its subject spread out. */
async function getCiChanges({ data }: { data: CiScope }) {
  return (await attention("change", data)).map(({ subject, metric, before, after }) => ({
    ...subject,
    metric,
    before,
    after,
  }));
}
const timeRange = { from: "2026-06-05T00:00:00.000Z", to: "2026-06-06T00:00:00.000Z" };

/** A run of `workflow` whose one job, `job`, had `result`. Times are on 2026-06-05 unless `day` says. */
function ciRun(
  n: number,
  time: string,
  result: string,
  options: {
    workflow?: string;
    job?: string;
    branch?: string;
    sha?: string;
    day?: string;
    jobSeconds?: number;
    failedStep?: string;
    labels?: string;
    queuedSeconds?: number;
  } = {},
) {
  const {
    workflow = "CI",
    job = "test",
    branch = "main",
    sha = `sha-${n}`,
    day = "2026-06-05",
    jobSeconds = 60,
    labels = "ubuntu-latest",
  } = options;
  const traceId = `trace-${n}`;
  const extra = {
    "everr.github.repository.default_branch": "main",
    "vcs.ref.head.revision": sha,
  };
  const jobFixture = {
    traceId,
    jobId: `${n}1`,
    name: job,
    result,
    start: `${day} ${time}:05`,
    durationSeconds: jobSeconds,
    branch,
    workflow,
    queuedSeconds: options.queuedSeconds ?? 5,
    labels,
    extra,
  };
  store.insertSpans([
    rootSpan({
      traceId,
      runId: String(n),
      start: `${day} ${time}:00`,
      durationSeconds: jobSeconds + 10,
      result,
      repo: "acme/web",
      branch,
      workflow,
      extra,
    }),
    jobSpan(jobFixture),
    ...(options.failedStep
      ? [stepSpan(jobFixture, { number: 4, name: options.failedStep, result: "failure" })]
      : []),
  ]);
}

beforeAll(() => {
  store = openCiRunsStore("everr-ci-health-");
  vi.mocked(query).mockImplementation(store.query as typeof query);
  // CI on main: passed, then failed twice at "Run tests".
  shipRerun();
  lintChanges();
  bakeOnOtherRunners();
  benchDay();
  queueDays();
  ciRun(1, "08:00", "success");
  ciRun(2, "09:00", "failure", { failedStep: "Run tests" });
  ciRun(3, "10:00", "failure", { failedStep: "Run tests" });
  // A pull request branch's failure doesn't change main's status.
  ciRun(4, "11:00", "failure", { branch: "feature" });
  // The same commit failed, then passed on a re-run.
  ciRun(5, "12:00", "failure", { branch: "feature", sha: "flaky" });
  ciRun(6, "12:30", "success", { branch: "feature", sha: "flaky" });
  // Release passes on main, on a self-hosted runner.
  ciRun(7, "08:00", "success", {
    workflow: "Release",
    job: "publish",
    labels: "self-hosted,linux",
  });
  // Nightly's build: always passed in 1m the day before; now fails a quarter
  // of the time and takes 3m.
  for (let i = 0; i < 6; i++) {
    ciRun(100 + i, `0${i}:00`, "success", {
      workflow: "Nightly",
      job: "build",
      day: "2026-06-04",
      labels: "ubuntu-latest",
    });
  }
  for (let i = 0; i < 8; i++) {
    ciRun(200 + i, `0${i}:00`, i < 2 ? "failure" : "success", {
      workflow: "Nightly",
      job: "build",
      jobSeconds: 180,
      labels: "ubuntu-latest",
    });
  }
});

afterAll(() => store.close());

/**
 * On its own days so the other tests' numbers don't move: Lint's lint job got
 * faster, its types job much slower, so the workflow uses more runner minutes.
 */
const lintDay = { from: "2026-06-12T00:00:00.000Z", to: "2026-06-13T00:00:00.000Z" };
function lintChanges() {
  for (let i = 0; i < 6; i++) {
    const before = { workflow: "Lint", day: "2026-06-11" };
    const after = { workflow: "Lint", day: "2026-06-12" };
    ciRun(400 + i, `0${i}:00`, "success", { ...before, job: "lint", jobSeconds: 300 });
    ciRun(410 + i, `0${i}:00`, "success", { ...before, job: "types", jobSeconds: 60 });
    ciRun(420 + i, `0${i}:00`, "success", { ...after, job: "lint", jobSeconds: 60 });
    ciRun(430 + i, `0${i}:00`, "success", { ...after, job: "types", jobSeconds: 600 });
  }
}

/**
 * On their own days so the other tests' numbers don't move: Bake ran once on
 * another provider's runner and once on GitHub's, then only on the other
 * provider's.
 */
const BLACKSMITH = "blacksmith-4vcpu-ubuntu-2404";
function bakeOnOtherRunners() {
  const bake = { workflow: "Bake", job: "bake" };
  ciRun(500, "08:00", "success", {
    ...bake,
    day: "2026-06-20",
    jobSeconds: 90,
    labels: BLACKSMITH,
  });
  ciRun(501, "09:00", "success", { ...bake, day: "2026-06-20" });
  ciRun(502, "08:00", "success", { ...bake, day: "2026-06-22", labels: BLACKSMITH });
}

/**
 * On its own day so the other tests' numbers don't move: Ship's deploy job
 * failed at its Deploy step, then passed when re-run.
 */
function shipRerun() {
  const day = "2026-06-10";
  for (const [n, attempt, result, deploySeconds] of [
    [300, 1, "failure", 50],
    [301, 2, "success", 40],
  ] as const) {
    const traceId = `trace-${n}`;
    const extra = {
      "everr.github.repository.default_branch": "main",
      "everr.github.workflow_run.run_attempt": String(attempt),
      "everr.github.workflow_job.run_attempt": String(attempt),
    };
    const job = {
      traceId,
      jobId: `${n}1`,
      name: "deploy",
      result,
      start: `${day} 0${attempt}:00:05`,
      durationSeconds: deploySeconds + 5,
      branch: "main",
      workflow: "Ship",
      labels: "ubuntu-latest",
      extra,
    };
    store.insertSpans([
      rootSpan({
        traceId,
        runId: "300",
        start: `${day} 0${attempt}:00:00`,
        durationSeconds: deploySeconds + 10,
        result,
        repo: "acme/web",
        branch: "main",
        workflow: "Ship",
        extra,
      }),
      jobSpan(job),
      stepSpan(job, {
        number: 1,
        name: `Run actions/checkout@${String(attempt).repeat(40)}`,
        result: "success",
        durationSeconds: 5,
      }),
      stepSpan(job, { number: 2, name: "Deploy", result, durationSeconds: deploySeconds }),
      jobSpan({ ...job, jobId: `${n}2`, name: "notify", result: "skip", durationSeconds: 0 }),
    ]);
  }
}
const shipDay = { from: "2026-06-10T00:00:00.000Z", to: "2026-06-11T00:00:00.000Z" };

/**
 * On its own day so the other tests' numbers don't move: Bench ran ten times,
 * one an hour from midnight, its job taking 10s, 20s, ... 100s (each run 10s
 * more), the last two failing. The first run's spans were delivered twice.
 */
const benchDay = () => {
  for (let i = 0; i < 10; i++) {
    const run = () =>
      ciRun(600 + i, `0${i}:00`, i < 8 ? "success" : "failure", {
        workflow: "Bench",
        job: "bench",
        day: "2026-06-15",
        jobSeconds: 10 * (i + 1),
      });
    run();
    if (i === 0) run();
  }
};
const bench = {
  timeRange: { from: "2026-06-15T00:00:00.000Z", to: "2026-06-16T00:00:00.000Z" },
  repo: "acme/web",
  workflowName: "Bench",
};

/** On their own days: Queue's jobs waited 5s for a runner, then a minute and a half. */
const queueDays = () => {
  for (let i = 0; i < 6; i++) {
    const queue = { workflow: "Queue", job: "wait" };
    ciRun(700 + i, `0${i}:00`, "success", { ...queue, day: "2026-06-17", queuedSeconds: 5 });
    ciRun(710 + i, `0${i}:00`, "success", { ...queue, day: "2026-06-18", queuedSeconds: 90 });
  }
};
const queueDay = { from: "2026-06-18T00:00:00.000Z", to: "2026-06-19T00:00:00.000Z" };

describe("failing on the default branch", () => {
  it("names each workflow whose latest default-branch run failed, since when and where", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-06T00:00:00Z") });
    const failing = await attention("failing", { timeRange });
    vi.useRealTimers();
    expect(failing.find((item) => item.subject.workflowName === "CI")).toMatchObject({
      subject: { repo: "acme/web", workflowName: "CI" },
      branch: "main",
      runs: 2,
      latest: { traceId: "trace-3", runId: "3" },
      since: { traceId: "trace-2", runId: "2" },
      job: { jobId: "31", jobName: "test", stepNumber: "4", stepName: "Run tests" },
    });
    // Release passed its latest run.
    expect(failing.some((item) => item.subject.workflowName === "Release")).toBe(false);
  });

  it("keeps to the scope, down to the job the latest run failed at", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-06T00:00:00Z") });
    const ci = { timeRange, repo: "acme/web", workflowName: "CI" };
    const inWorkflow = await attention("failing", ci);
    const atTest = await attention("failing", { ...ci, jobName: "test" });
    const atLint = await attention("failing", { ...ci, jobName: "lint" });
    const otherWorkflow = await attention("failing", { ...ci, workflowName: "Release" });
    vi.useRealTimers();
    expect(inWorkflow.map((item) => item.subject.workflowName)).toEqual(["CI"]);
    expect(atTest).toHaveLength(1);
    expect(atLint).toEqual([]);
    expect(otherWorkflow).toEqual([]);
  });

  it("counts the repositories that ran CI in the scope", async () => {
    expect((await getCiAttention({ data: { timeRange } })).repos).toBe(1);
  });
});

describe("changes", () => {
  it("names the jobs whose failure rate or passing duration moved the most since the previous period", async () => {
    const changes = await getCiChanges({ data: { timeRange } });
    expect(changes).toEqual(
      expect.arrayContaining([
        {
          repo: "acme/web",
          workflowName: "Nightly",
          jobName: "build",
          metric: "duration",
          before: 60_000,
          after: 180_000,
        },
        {
          repo: "acme/web",
          workflowName: "Nightly",
          jobName: "build",
          metric: "failureRate",
          before: 0,
          after: 25,
        },
      ]),
    );
    // CI had no runs the day before: nothing to compare.
    expect(changes.some((c) => c.workflowName === "CI")).toBe(false);
  });

  it("ranks the changes that got worse by how much, against at least their smallest move", async () => {
    const changes = await getCiChanges({ data: { timeRange } });
    // Failure rate 0 -> 25 is 2.5 times its smallest move of 10 points;
    // duration 1m -> 3m is twice what it was.
    expect(changes.filter((c) => c.workflowName === "Nightly").map((c) => c.metric)).toEqual([
      "failureRate",
      "duration",
    ]);
  });

  it("leaves out changes for the better", async () => {
    const changes = await getCiChanges({ data: { timeRange: lintDay } });
    expect(changes.map((c) => [c.jobName, c.metric, c.before, c.after])).toEqual([
      ["types", "duration", 60_000, 600_000],
      [undefined, "runnerMinutes", 36, 66],
    ]);
  });

  it("gives a job's level only the job's own changes", async () => {
    const changes = await getCiChanges({
      data: { timeRange: lintDay, repo: "acme/web", workflowName: "Lint", jobName: "types" },
    });
    expect(changes.map((c) => [c.jobName, c.metric])).toEqual([["types", "duration"]]);
  });
});

describe("flaky jobs", () => {
  it("finds jobs that both passed and failed on the same commit", async () => {
    expect(await attention("flaky", { timeRange })).toEqual([
      {
        kind: "flaky",
        subject: { repo: "acme/web", workflowName: "CI", jobName: "test" },
        commits: 1,
        lastSeenMs: Date.parse("2026-06-05T12:00:05Z"),
        latestFailure: { traceId: "trace-5", jobId: "51" },
      },
    ]);
  });
});

describe("getCiStats", () => {
  it("gives each workflow's numbers for the range and the period before it", async () => {
    const { rows: workflows } = await getCiStats({ data: { timeRange } });
    expect(workflows.find((w) => w.name === "CI")).toEqual({
      repo: "acme/web",
      workflowName: "CI",
      name: "CI",
      current: {
        runs: 6,
        rerunRate: 0,
        successRate: 33.3,
        p95DurationMs: 70_000,
        runnerMinutes: 6,
        estimatedCost: 0.036,
        failedMinutes: 4,
        unpricedMinutes: 0,
      },
      previous: null,
      recent: ["success", "failure", "failure"],
    });
    expect(workflows.find((w) => w.name === "Nightly")).toMatchObject({
      current: {
        runs: 8,
        rerunRate: 0,
        successRate: 75,
        runnerMinutes: 24,
        estimatedCost: 0.144,
        failedMinutes: 6,
        unpricedMinutes: 0,
      },
      previous: {
        runs: 6,
        rerunRate: 0,
        successRate: 100,
        runnerMinutes: 6,
        estimatedCost: 0.036,
        failedMinutes: 0,
        unpricedMinutes: 0,
      },
    });
    expect(workflows[0]?.name).toBe("Nightly");
  });

  it("ranks the workflows on the server and sends the first ones", async () => {
    const all = await getCiStats({ data: { timeRange } });
    const page = await getCiStats({ data: { timeRange, sort: "successRate", limit: 1 } });
    expect(page.rows.map((w) => w.name)).toEqual(["CI"]);
    expect(page.total).toBeGreaterThan(1);
    expect(page.total).toBe(all.total);
    expect(page.repos).toBe(all.repos);
    const byCost = await getCiStats({
      data: { timeRange, sort: "estimatedCost", limit: 1 },
    });
    expect(byCost.rows[0]).toMatchObject({
      name: "Nightly",
      current: { estimatedCost: 0.144 },
      previous: { estimatedCost: 0.036 },
    });
  });
});

describe("getCiOverview", () => {
  it("sums every workflow for the range and the period before it, with the range's trend", async () => {
    const overview = await getCiOverview({ data: { timeRange } });
    expect(overview).toMatchObject({
      current: {
        runs: 15,
        rerunRate: 0,
        successRate: 66.7,
        p95DurationMs: 190_000,
        runnerMinutes: 31,
        // Release runs on a self-hosted runner, which costs nothing.
        estimatedCost: 0.18,
        failedMinutes: 10,
        unpricedMinutes: 0,
      },
      previous: {
        runs: 6,
        rerunRate: 0,
        successRate: 100,
        p95DurationMs: 70_000,
        runnerMinutes: 6,
        estimatedCost: 0.036,
        failedMinutes: 0,
        unpricedMinutes: 0,
      },
    });
    expect(overview.trend.runnerMinutes).toHaveLength(14);
    expect(overview.trend.failedMinutes.reduce<number>((sum, v) => sum + (v ?? 0), 0)).toBe(10);
    // The first bucket holds Nightly's first two runs, both failed; the range's rate hides that.
    expect(overview.trend.successRate[0]).toBe(0);
  });
});

describe("scoped numbers", () => {
  it("gives a workflow's numbers against the previous period", async () => {
    const overview = await getCiOverview({
      data: { timeRange, repo: "acme/web", workflowName: "Nightly" },
    });
    expect(overview).toMatchObject({
      current: {
        runs: 8,
        successRate: 75,
        runnerMinutes: 24,
        estimatedCost: 0.144,
        failedMinutes: 6,
        unpricedMinutes: 0,
      },
      previous: {
        runs: 6,
        successRate: 100,
        runnerMinutes: 6,
        estimatedCost: 0.036,
        failedMinutes: 0,
        unpricedMinutes: 0,
      },
    });
  });

  it("counts a job's own runs for a job", async () => {
    const overview = await getCiOverview({
      data: { timeRange, repo: "acme/web", workflowName: "CI", jobName: "test" },
    });
    expect(overview.current).toEqual({
      runs: 6,
      rerunRate: 0,
      successRate: 33.3,
      p95DurationMs: 60_000,
      runnerMinutes: 6,
      estimatedCost: 0.036,
      failedMinutes: 4,
      unpricedMinutes: 0,
    });
    expect(overview.previous).toBeNull();
  });

  it("lists a workflow's jobs with their numbers and the previous period's", async () => {
    const { rows: jobs } = await getCiStats({
      data: { timeRange, repo: "acme/web", workflowName: "Nightly" },
    });
    expect(jobs).toEqual([
      {
        repo: "acme/web",
        workflowName: "Nightly",
        name: "build",
        current: {
          runs: 8,
          rerunRate: 0,
          successRate: 75,
          p95DurationMs: 180_000,
          runnerMinutes: 24,
          estimatedCost: 0.144,
          failedMinutes: 6,
          unpricedMinutes: 0,
        },
        previous: expect.objectContaining({ runs: 6, successRate: 100 }),
        recent: [
          "failure",
          "failure",
          "success",
          "success",
          "success",
          "success",
          "success",
          "success",
        ],
      },
    ]);
  });
});

describe("runners without a known price", () => {
  const bake = (from: string, to: string) => ({
    timeRange: { from, to },
    repo: "acme/web",
    workflowName: "Bake",
  });

  it("leaves them out of the cost, and says how much runner time it left out", async () => {
    const overview = await getCiOverview({
      data: bake("2026-06-20T00:00:00.000Z", "2026-06-21T00:00:00.000Z"),
    });
    // Only the GitHub runner's job is priced: one minute at $0.006.
    expect(overview.current).toMatchObject({
      runnerMinutes: 3,
      estimatedCost: 0.006,
      unpricedMinutes: 2,
    });
  });

  it("names no cost when no runner has a known price", async () => {
    const scope = bake("2026-06-22T00:00:00.000Z", "2026-06-23T00:00:00.000Z");
    const overview = await getCiOverview({ data: scope });
    expect(overview.current).toMatchObject({ estimatedCost: null, unpricedMinutes: 1 });
    const { rows } = await getCiStats({
      data: { timeRange: scope.timeRange, sort: "estimatedCost" },
    });
    expect(rows.map((w) => [w.name, w.current.estimatedCost])).toEqual([["Bake", null]]);
  });
});

describe("re-runs and steps", () => {
  it("counts runs started again with Re-run", async () => {
    const overview = await getCiOverview({
      data: { timeRange: shipDay, repo: "acme/web", workflowName: "Ship" },
    });
    // Each job is billed a whole minute: 55s and 45s cost two minutes.
    expect(overview.current).toMatchObject({
      runs: 2,
      rerunRate: 50,
      successRate: 50,
      estimatedCost: 0.012,
    });
  });

  it("lists a job's steps with their own numbers", async () => {
    const { rows: steps } = await getCiStats({
      data: { timeRange: shipDay, repo: "acme/web", workflowName: "Ship", jobName: "deploy" },
    });
    expect(steps.map((step) => step.name)).toEqual(["Deploy", "Run actions/checkout"]);
    expect(steps[0]).toMatchObject({
      current: {
        runs: 2,
        successRate: 50,
        rerunRate: 50,
        runnerMinutes: 2,
        // A step costs its own time, unrounded: 90s.
        estimatedCost: 0.009,
        failedMinutes: 1,
        unpricedMinutes: 0,
      },
      previous: null,
      recent: ["failure", "success"],
    });
    expect(steps[1]?.current).toMatchObject({
      runs: 2,
      successRate: 100,
      p95DurationMs: 5_000,
      estimatedCost: 0.001,
    });
  });

  it("leaves out jobs that were skipped every time", async () => {
    const { rows: jobs } = await getCiStats({
      data: { timeRange: shipDay, repo: "acme/web", workflowName: "Ship" },
    });
    expect(jobs.map((job) => job.name)).toEqual(["deploy"]);
  });
});

describe("exact numbers", () => {
  it("counts each run once when its spans were delivered twice", async () => {
    const { current } = await getCiOverview({ data: bench });
    // 10+20+...+100 = 550s of runner time, 9.2 minutes.
    expect(current).toEqual({
      runs: 10,
      rerunRate: 0,
      successRate: 80,
      // Runs take 20s to 110s; the 95th percentile falls 55% of the way
      // from the 9th (100s) to the 10th (110s).
      p95DurationMs: 105_500,
      runnerMinutes: 9,
      // Billed per job, rounded up: six jobs of a minute, four of two, at $0.006.
      estimatedCost: 0.084,
      unpricedMinutes: 0,
      // The two failed jobs: 90s and 100s.
      failedMinutes: 3,
    });
  });

  it("takes a job's percentile over the job's own durations", async () => {
    const { current } = await getCiOverview({ data: { ...bench, jobName: "bench" } });
    // 10s to 100s: 55% of the way from 90s to 100s.
    expect(current).toMatchObject({ runs: 10, p95DurationMs: 95_500, successRate: 80 });
  });

  it("splits the range into 14 buckets for the trend", async () => {
    const { trend } = await getCiOverview({ data: bench });
    // A bucket is 24h / 14, about 1h43m: runs 0-1, 2-3, 4-5, 6, 7-8 and 9
    // share buckets 0 to 5; the rest of the day had no runs.
    const empty = <T>(value: T) => Array<T>(8).fill(value);
    expect(trend.successRate).toEqual([100, 100, 100, 100, 50, 0, ...empty(null)]);
    expect(trend.runnerMinutes).toEqual([1, 1, 2, 1, 3, 2, ...empty(0)]);
    expect(trend.failedMinutes).toEqual([0, 0, 0, 0, 2, 2, ...empty(0)]);
    // Runs of 20s and 30s: 95% of the way from one to the other.
    expect(trend.p95DurationMs[0]).toBe(29_500);
  });

  it("names a workflow whose jobs waited longer for a runner", async () => {
    const changes = await getCiChanges({ data: { timeRange: queueDay } });
    expect(changes).toContainEqual({
      repo: "acme/web",
      workflowName: "Queue",
      metric: "queue",
      before: 5_000,
      after: 90_000,
    });
  });
});
