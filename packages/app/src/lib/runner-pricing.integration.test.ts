import { afterAll, describe, expect, it } from "vite-plus/test";
import { openCiRunsStore } from "#app/testing/ci-runs-store.ts";
import { getRunnerPricing, runnerRateSql } from "./runner-pricing";

const store = openCiRunsStore("everr-runner-pricing-");
afterAll(() => store.close());

describe("runnerRateSql", () => {
  it("prices every runner as getRunnerPricing does", async () => {
    const labels = [
      "ubuntu-latest",
      " Ubuntu-24.04 ",
      "ubuntu-slim",
      "ubuntu-24.04-arm",
      "windows-2025-vs2026",
      "windows-11-arm",
      "macos-15-intel",
      "macos-15-large",
      "xcode-27-xlarge",
      "self-hosted,linux,x64",
      "blacksmith-4vcpu-ubuntu-2404",
      "ubuntu-8-core",
      "ubuntu-latest,gpu",
      "",
    ];
    const rows = await store.query(
      `SELECT labels, ${runnerRateSql("labels")} AS rate
        FROM (SELECT arrayJoin({labels:Array(String)}) AS labels)`,
      "",
      { labels },
    );
    expect(rows).toEqual(
      labels.map((l) => ({ labels: l, rate: getRunnerPricing(l)?.ratePerMinute ?? null })),
    );
  });
});
