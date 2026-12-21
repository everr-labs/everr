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
import { getRunHistory } from "./runs/server";

let store: CiRunsStore;

/** One finished run with a `test` job, at `hour` on 2026-06-05. */
function ciRun(
  n: number,
  hour: string,
  result: string,
  options: {
    branch?: string;
    workflow?: string;
    defaultBranch?: string;
    /** Another attempt of this run. */
    runId?: string;
    failedStep?: string;
  } = {},
) {
  const traceId = `trace-${n}`;
  const { branch = "main", workflow = "CI", defaultBranch = "main" } = options;
  const job = {
    traceId,
    jobId: `${n}1`,
    name: "test",
    result,
    start: `2026-06-05 ${hour}:00:05`,
    durationSeconds: 60,
    branch,
    workflow,
    queuedSeconds: 5,
  };
  return [
    rootSpan({
      traceId,
      runId: options.runId ?? String(n),
      start: `2026-06-05 ${hour}:00:00`,
      durationSeconds: 70,
      result,
      repo: "acme/web",
      branch,
      workflow,
      extra: {
        "everr.git.head_commit.message": `commit ${n}`,
        ...(defaultBranch ? { "everr.github.repository.default_branch": defaultBranch } : {}),
      },
    }),
    jobSpan(job),
    ...(options.failedStep
      ? [stepSpan(job, { number: 3, name: options.failedStep, result: "failure" })]
      : []),
  ];
}

beforeAll(() => {
  store = openCiRunsStore("everr-run-history-");
  vi.mocked(query).mockImplementation(store.query as typeof query);
  store.insertSpans([
    ...ciRun(1, "08", "success"),
    ...ciRun(2, "09", "failure", { failedStep: "Run tests" }),
    // A redelivered webhook writes the root span twice; the run counts once.
    ...ciRun(2, "09", "failure").slice(0, 1),
    ...ciRun(3, "10", "success"),
    ...ciRun(4, "10", "failure", { branch: "feature" }),
    ...ciRun(5, "10", "failure", { workflow: "Deploy" }),
    ...ciRun(6, "11", "failure"),
    ...ciRun(7, "12", "success"),
    // A pull request branch's run, compared with main.
    ...ciRun(8, "11", "failure", { branch: "feature" }),
    // More runs on the feature branch than on main: the default branch is the
    // one GitHub reports, not the busiest.
    ...ciRun(9, "07", "success", { branch: "feature" }),
    ...ciRun(10, "07", "success", { branch: "feature" }),
    ...ciRun(11, "07", "success", { branch: "feature" }),
    ...ciRun(12, "07", "success", { branch: "feature" }),
    // Collected before the default branch was recorded.
    ...ciRun(13, "12", "failure", { defaultBranch: "" }),
    // An earlier attempt of run 7: the same commit, not an earlier run.
    ...ciRun(14, "11", "failure", { runId: "7" }),
  ]);
});

afterAll(() => store.close());

describe("getRunHistory", () => {
  it("lists the workflow's earlier runs on main, newest first, with each job's results", async () => {
    const history = await getRunHistory({ data: "trace-6" });
    expect(history?.branch).toBe("main");
    expect(
      history?.runs.map((run) => [run.traceId, run.conclusion, run.headSha, run.title]),
    ).toEqual([
      ["trace-3", "success", "3-sha", "commit 3"],
      ["trace-2", "failure", "2-sha", "commit 2"],
      ["trace-1", "success", "1-sha", "commit 1"],
    ]);
    expect(history?.runs[0]).toMatchObject({
      runId: "3",
      startMs: Date.parse("2026-06-05T10:00:00Z"),
      durationMs: 70_000,
    });
    expect(history?.jobs).toEqual({
      test: [
        { traceId: "trace-3", conclusion: "success", durationMs: 60_000, queuedMs: 5_000 },
        {
          traceId: "trace-2",
          conclusion: "failure",
          durationMs: 60_000,
          queuedMs: 5_000,
          failingStep: "Run tests",
        },
        { traceId: "trace-1", conclusion: "success", durationMs: 60_000, queuedMs: 5_000 },
      ],
    });
  });

  it("compares a pull request branch's run with main", async () => {
    const history = await getRunHistory({ data: "trace-8" });
    expect(history?.branch).toBe("main");
    expect(history?.runs.map((run) => run.traceId)).toEqual(["trace-3", "trace-2", "trace-1"]);
  });

  it("leaves out other attempts of the same run", async () => {
    const history = await getRunHistory({ data: "trace-7" });
    expect(history?.runs.map((run) => run.traceId)).toEqual([
      "trace-6",
      "trace-3",
      "trace-2",
      "trace-1",
    ]);
  });

  it("is null for a run that doesn't record its repository's default branch", async () => {
    expect(await getRunHistory({ data: "trace-13" })).toBeNull();
  });

  it("is empty for the first run, and null for an unknown one", async () => {
    expect(await getRunHistory({ data: "trace-1" })).toEqual({
      branch: "main",
      runs: [],
      jobs: {},
    });
    expect(await getRunHistory({ data: "trace-missing" })).toBeNull();
  });
});
