import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";
import { JobTimeline } from "./job-timeline";

const START = Date.parse("2026-06-05T12:00:00Z");

function lane(jobId: string) {
  const row = document.querySelector(`[data-job-id="${jobId}"]`);
  const segment = (name: string) => row?.querySelector<HTMLElement>(`[data-segment="${name}"]`);
  return { row, running: segment("running"), queued: segment("queued") };
}

describe("JobTimeline", () => {
  it("places each job on the run's clock, with its queue time before it", () => {
    render(
      <JobTimeline
        startMs={START}
        durationMs={100_000}
        selectedJobId="test"
        jobs={[
          {
            jobId: "build",
            name: "build",
            conclusion: "success",
            startMs: START,
            durationMs: 40_000,
          },
          {
            jobId: "deploy",
            name: "deploy",
            conclusion: "skip",
            startMs: START + 100_000,
            durationMs: 0,
            queuedMs: 5_000,
          },
          {
            jobId: "test",
            name: "test",
            conclusion: "failure",
            startMs: START + 50_000,
            durationMs: 50_000,
            queuedMs: 10_000,
          },
        ]}
        renderName={(job, name) => <a href={`/jobs/${job.jobId}`}>{name}</a>}
      />,
    );

    const build = lane("build");
    expect(build.running?.style.left).toBe("0%");
    expect(build.running?.style.width).toBe("40%");
    expect(build.queued).toBeNull();

    const test = lane("test");
    expect(test.running?.style.left).toBe("50%");
    expect(test.running?.style.width).toBe("50%");
    expect(test.queued?.style.left).toBe("40%");
    expect(test.queued?.style.width).toBe("10%");
    expect(test.running?.style.backgroundColor).toBe("var(--destructive)");
    expect(test.running?.textContent).toBe("50.0s");
    expect(test.row?.className).toContain("bg-accent");

    const deploy = lane("deploy");
    expect(deploy.running).toBeNull();
    expect(deploy.queued).toBeNull();

    expect(screen.getByRole("link", { name: "test" }).getAttribute("href")).toBe("/jobs/test");
  });
});
