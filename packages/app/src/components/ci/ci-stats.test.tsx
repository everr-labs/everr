import { render } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";
import type { CiStatKey, CiStats } from "#app/data/ci-health/schemas.ts";
import { Delta, StatValue } from "./ci-stats";

const stats = (overrides: Partial<CiStats> = {}): CiStats => ({
  runs: 10,
  rerunRate: 10,
  successRate: 80,
  p95DurationMs: 105_500,
  runnerMinutes: 9,
  estimatedCost: 0.084,
  unpricedMinutes: 0,
  failedMinutes: 3,
  ...overrides,
});

const value = (stat: CiStatKey, current: CiStats) =>
  render(<StatValue stat={stat} stats={current} />).container;
const change = (stat: CiStatKey, current: CiStats, previous: CiStats | null) =>
  render(<Delta stat={stat} current={current} previous={previous} />).container.textContent;

describe("StatValue", () => {
  it("shows each number as the server rounded it", () => {
    expect(value("runs", stats({ runs: 12_345 })).textContent).toBe("12,345");
    // One decimal, never rounded up to a whole: 99.6% isn't 100%.
    expect(value("successRate", stats({ successRate: 99.6 })).textContent).toBe("99.6%");
    // Elapsed time drops the part of a second: 105.5s reads 1m 45s.
    expect(value("p95DurationMs", stats()).textContent).toBe("1m 45s");
    expect(value("estimatedCost", stats()).textContent).toBe("$0.08");
    // A step can cost less than a cent.
    expect(value("estimatedCost", stats({ estimatedCost: 0.0012 })).textContent).toBe("$0.0012");
  });

  it("says why a success rate is missing", () => {
    const missing = value("successRate", stats({ successRate: null }));
    expect(missing.textContent).toBe("-");
    expect(missing.querySelector("[title]")?.getAttribute("title")).toMatch(/default branch/);
  });

  it("marks a cost that leaves out runners without a known price", () => {
    const partial = value("estimatedCost", stats({ unpricedMinutes: 33 }));
    expect(partial.textContent).toBe("$0.08+");
    expect(partial.querySelector("[title]")?.getAttribute("title")).toBe(
      "Leaves out 33 runner minutes on runners without a known price",
    );
    expect(
      value("estimatedCost", stats({ estimatedCost: null, unpricedMinutes: 1 })).textContent,
    ).toBe("unpriced");
  });
});

describe("Delta", () => {
  it("gives a rate's change in percentage points", () => {
    expect(change("successRate", stats({ successRate: 71.4 }), stats())).toBe("▼ 8.6 pts");
    expect(change("rerunRate", stats({ rerunRate: 11.8 }), stats())).toBe("▲ 1.8 pts");
  });

  it("gives other changes relative to what they were", () => {
    expect(change("runs", stats({ runs: 21 }), stats())).toBe("▲ 110%");
    expect(change("p95DurationMs", stats({ p95DurationMs: 52_750 }), stats())).toBe("▼ 50%");
    expect(change("failedMinutes", stats({ failedMinutes: 2 }), stats({ failedMinutes: 0 }))).toBe(
      "▲ from 0",
    );
  });

  it("shows nothing without a change, or without the previous period", () => {
    expect(change("runs", stats(), stats())).toBe("");
    // Under a twentieth of a point rounds to none.
    expect(change("successRate", stats({ successRate: 80.04 }), stats())).toBe("");
    expect(change("runs", stats(), null)).toBe("");
    expect(change("successRate", stats({ successRate: null }), stats())).toBe("");
  });

  it("compares no cost that leaves runners out", () => {
    const priced = stats();
    const partial = stats({ estimatedCost: 0.02, unpricedMinutes: 40 });
    expect(change("estimatedCost", partial, priced)).toBe("");
    expect(change("estimatedCost", priced, partial)).toBe("");
    expect(change("estimatedCost", stats({ estimatedCost: 0.168 }), priced)).toBe("▲ 100%");
  });
});
