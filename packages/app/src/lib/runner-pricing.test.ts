import { describe, expect, it } from "vite-plus/test";
import { formatCost, getRunnerPricing, jobCost } from "./runner-pricing";

describe("getRunnerPricing", () => {
  it.each([
    ["ubuntu-latest", 0.006, "Linux 2-core"],
    ["ubuntu-24.04", 0.006, "Linux 2-core"],
    ["ubuntu-slim", 0.002, "Linux 1-core"],
    ["ubuntu-24.04-arm", 0.005, "Linux 2-core ARM"],
    ["windows-latest", 0.01, "Windows 2-core"],
    ["windows-2025-vs2026", 0.01, "Windows 2-core"],
    ["windows-11-arm", 0.01, "Windows 2-core ARM"],
    ["macos-latest", 0.062, "macOS"],
    ["macos-15-intel", 0.062, "macOS"],
    ["macos-15-large", 0.077, "macOS 12-core"],
    ["macos-latest-xlarge", 0.102, "macOS M2 Pro"],
    ["Ubuntu-Latest", 0.006, "Linux 2-core"],
  ])("prices GitHub's %s runner", (labels, ratePerMinute, tier) => {
    expect(getRunnerPricing(labels)).toEqual({ ratePerMinute, tier });
  });

  it("counts self-hosted runners as free, whatever else they are labelled", () => {
    expect(getRunnerPricing("self-hosted,linux,x64")).toEqual({
      ratePerMinute: 0,
      tier: "Self-Hosted",
    });
    expect(getRunnerPricing("self-hosted,ubuntu-latest")?.ratePerMinute).toBe(0);
  });

  it.each([
    ["another provider's runner", "blacksmith-4vcpu-ubuntu-2404"],
    ["an organization's larger runner", "ubuntu-8-core"],
    ["a runner group's labels", "linux,x64"],
    ["several labels", "ubuntu-latest,gpu"],
    ["no labels", ""],
  ])("has no price for %s", (_, labels) => {
    expect(getRunnerPricing(labels)).toBeUndefined();
  });
});

describe("jobCost", () => {
  it("bills a job's time rounded up to a whole minute", () => {
    expect(jobCost("ubuntu-latest", 90_000)).toBe(0.012);
  });

  it("has no cost for a runner without a known price", () => {
    expect(jobCost("blacksmith-4vcpu-ubuntu-2404", 90_000)).toBeUndefined();
  });
});

describe("formatCost", () => {
  it("formats zero", () => {
    expect(formatCost(0)).toBe("$0.00");
  });

  it("formats normal values with 2 decimals", () => {
    expect(formatCost(1.5)).toBe("$1.50");
    expect(formatCost(123.456)).toBe("$123.46");
  });

  it("formats sub-cent values with 4 decimals", () => {
    expect(formatCost(0.005)).toBe("$0.0050");
  });
});
