import type { RunHistogramBucket, RunsHistogramInput } from "../schemas";

/**
 * Data source for the run volume histogram. The web app implements this
 * against authenticated server functions, keeping transport details out of
 * the UI.
 */
export interface RunsRepositoryLike {
  histogram(input: RunsHistogramInput): Promise<RunHistogramBucket[]>;
}
