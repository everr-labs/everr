import { describe, expect, it } from "vite-plus/test";
import type { RunSummary, Job, RunHistory } from "#app/data/runs/schemas.ts";
import { compareUrl, failureVerdict, jobFindings, usualRunDurationMs } from "./run-verdict";

function job(overrides: Partial<Job> = {}): Job {
  return {
    jobId: "1",
    name: "test",
    conclusion: "success",
    durationMs: 60_000,
    startMs: 0,
    ...overrides,
  };
}

/**
 * History from the `test` job's earlier results, newest first. A failure at a
 * step is written `failure:<step>`.
 */
function history(...results: string[]): RunHistory {
  const parsed = results.map((result) => {
    const [conclusion = "", failingStep] = result.split(":");
    return { conclusion, failingStep };
  });
  const runs: RunSummary[] = parsed.map(({ conclusion }, i) => ({
    traceId: `trace-${i}`,
    runId: String(100 - i),
    runAttempt: 1,
    conclusion,
    branch: "main",
    headSha: `sha-${i}`,
    title: `commit ${i}`,
    startMs: 0,
    durationMs: 120_000,
  }));
  return {
    branch: "main",
    runs,
    jobs: {
      test: runs.map((run, i) => ({
        traceId: run.traceId,
        conclusion: run.conclusion,
        durationMs: 60_000,
        queuedMs: 5_000,
        failingStep: parsed[i]?.failingStep,
      })),
    },
  };
}

const STEP = "Run tests";

describe("failureVerdict", () => {
  it("calls a failure new when no earlier run failed at its step, naming the last pass", () => {
    const verdict = failureVerdict(history("success", "success"), "test", STEP);
    expect(verdict).toMatchObject({ kind: "new", finishedRuns: 2, lastPassing: { runId: "100" } });
    // Failures at another step are other problems.
    expect(
      failureVerdict(history("failure:Build", "success", "failure:Lint"), "test", STEP),
    ).toMatchObject({ kind: "new", finishedRuns: 3, lastPassing: { runId: "99" } });
  });

  it("calls it ongoing when the runs before failed at the same step, naming where it started", () => {
    const verdict = failureVerdict(
      history(`failure:${STEP}`, `failure:${STEP}`, "success"),
      "test",
      STEP,
    );
    expect(verdict).toMatchObject({
      kind: "ongoing",
      failedRuns: 2,
      firstFailing: { runId: "99" },
      lastPassing: { runId: "98" },
    });
    expect(failureVerdict(history(`failure:${STEP}`), "test", STEP)).toMatchObject({
      kind: "ongoing",
      failedRuns: 1,
      lastPassing: undefined,
    });
  });

  it("matches failures with no failed step to each other", () => {
    expect(failureVerdict(history("failure", `failure:${STEP}`), "test", undefined)).toMatchObject({
      kind: "ongoing",
      failedRuns: 1,
    });
  });

  it("calls it intermittent when it failed at the same step before, but not the run before", () => {
    expect(
      failureVerdict(
        history("success", `failure:${STEP}`, "failure:Build", "skip", "success"),
        "test",
        STEP,
      ),
    ).toEqual({ kind: "intermittent", failures: 1, finishedRuns: 4 });
  });

  it("has nothing to say without earlier runs of the job", () => {
    expect(failureVerdict(history(), "test", STEP)).toEqual({ kind: "unknown" });
    expect(failureVerdict(history("skip", "cancellation"), "test", STEP)).toEqual({
      kind: "unknown",
    });
    expect(failureVerdict(history("success"), "lint", STEP)).toEqual({ kind: "unknown" });
  });
});

describe("jobFindings", () => {
  it("lists jobs that ran or queued much longer than usual", () => {
    const findings = jobFindings(
      [
        job({ jobId: "slow", durationMs: 150_000 }),
        job({ jobId: "queued", queuedMs: 120_000 }),
        job({ jobId: "fine", durationMs: 85_000, queuedMs: 20_000 }),
        job({ jobId: "skipped", conclusion: "skip", durationMs: 0 }),
      ],
      history("success", "success"),
    );
    expect(findings.map((f) => [f.job.jobId, f.slowerBy, f.queued])).toEqual([
      ["slow", { usualMs: 60_000 }, undefined],
      ["queued", undefined, { usualMs: 5_000 }],
    ]);
  });
});

describe("usualRunDurationMs", () => {
  it("is the median of the earlier successful runs", () => {
    expect(usualRunDurationMs(history("success", "failure"))).toBe(120_000);
    expect(usualRunDurationMs(history("failure"))).toBeUndefined();
  });
});

describe("compareUrl", () => {
  it("links the commits between two runs on the run's GitHub host", () => {
    const run = { repo: "acme/web", htmlUrl: "https://ghe.acme.dev/acme/web/actions/runs/1" };
    expect(compareUrl(run, "aaa", "bbb")).toBe("https://ghe.acme.dev/acme/web/compare/aaa...bbb");
    expect(compareUrl({ repo: "acme/web" }, "aaa", "bbb")).toBe(
      "https://github.com/acme/web/compare/aaa...bbb",
    );
    expect(compareUrl(run, "aaa", "aaa")).toBeUndefined();
    expect(compareUrl(run, "", "bbb")).toBeUndefined();
  });
});
