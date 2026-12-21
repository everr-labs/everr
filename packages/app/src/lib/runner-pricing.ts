/** What a runner costs a minute, and what to call it. */
export interface RunnerPricing {
  ratePerMinute: number;
  tier: string;
}

const SELF_HOSTED: RunnerPricing = { ratePerMinute: 0, tier: "Self-Hosted" };

/**
 * GitHub-hosted runners by the label a job asks for, at GitHub's list price
 * (https://docs.github.com/en/billing/reference/actions-runner-pricing, labels
 * from https://docs.github.com/en/actions/reference/runners/github-hosted-runners
 * and .../larger-runners). Only GitHub's own labels are here: a larger Linux
 * or Windows runner is named by its organization, and other providers set
 * their own prices, so their cost is not known.
 */
const GITHUB_HOSTED: { label: RegExp; pricing: RunnerPricing }[] = [
  { label: /^ubuntu-slim$/, pricing: { ratePerMinute: 0.002, tier: "Linux 1-core" } },
  {
    label: /^ubuntu-(latest|\d+\.\d+)$/,
    pricing: { ratePerMinute: 0.006, tier: "Linux 2-core" },
  },
  { label: /^ubuntu-\d+\.\d+-arm$/, pricing: { ratePerMinute: 0.005, tier: "Linux 2-core ARM" } },
  {
    label: /^windows-(latest|\d{4})(-vs\d{4})?$/,
    pricing: { ratePerMinute: 0.01, tier: "Windows 2-core" },
  },
  {
    label: /^windows-11(-vs\d{4})?-arm$/,
    pricing: { ratePerMinute: 0.01, tier: "Windows 2-core ARM" },
  },
  {
    label: /^(macos-(latest|\d+)(-intel)?|xcode-\d+)$/,
    pricing: { ratePerMinute: 0.062, tier: "macOS" },
  },
  {
    label: /^macos-(latest|\d+)-large$/,
    pricing: { ratePerMinute: 0.077, tier: "macOS 12-core" },
  },
  {
    label: /^(macos-(latest|\d+)|xcode-\d+)-xlarge$/,
    pricing: { ratePerMinute: 0.102, tier: "macOS M2 Pro" },
  },
];

/**
 * The price of the runner a job ran on, from the labels it asked for
 * (comma-separated). Self-hosted runners cost nothing. A GitHub-hosted runner
 * is asked for by exactly one of GitHub's labels. Any other runner has no
 * known price: undefined.
 */
export function getRunnerPricing(labelsString: string): RunnerPricing | undefined {
  const labels = labelsString
    .split(",")
    .map((label) => label.trim().toLowerCase())
    .filter(Boolean);
  if (labels.includes("self-hosted")) return SELF_HOSTED;
  const [label] = labels;
  if (labels.length !== 1 || !label) return undefined;
  return GITHUB_HOSTED.find((runner) => runner.label.test(label))?.pricing;
}

/**
 * `getRunnerPricing`'s rate per minute as a ClickHouse expression over a
 * labels column, built from the same table so SQL and TypeScript agree. Null
 * when the runner's price is not known.
 */
export function runnerRateSql(labels: string): string {
  const list = `arrayFilter(x -> x != '', arrayMap(x -> lowerUTF8(trimBoth(x)), splitByChar(',', ${labels})))`;
  const branches = GITHUB_HOSTED.map(
    ({ label, pricing }) =>
      `match(arrayElement(${list}, 1), '${label.source.replaceAll("\\", "\\\\")}'), ${pricing.ratePerMinute}`,
  );
  return `multiIf(
    has(${list}, 'self-hosted'), ${SELF_HOSTED.ratePerMinute},
    length(${list}) != 1, NULL,
    ${branches.join(",\n    ")},
    NULL
  )`;
}

/**
 * What a job cost: its time rounded up to a whole minute, as GitHub bills
 * each job, at its runner's price. Undefined when the runner's price is not
 * known.
 */
export function jobCost(labelsString: string, durationMs: number): number | undefined {
  const pricing = getRunnerPricing(labelsString);
  return pricing && Math.ceil(durationMs / 60_000) * pricing.ratePerMinute;
}

export function formatCost(usd: number): string {
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
