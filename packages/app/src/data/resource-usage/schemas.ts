export interface ResourceUsagePoint {
  timestamp: number; // Unix ms
  cpuAvg: number; // 0–100
  cpuMax: number; // 0–100
  memoryUsed: number; // bytes
  memoryLimit: number; // bytes
  memoryUtilization: number; // 0–100
  filesystemUsed: number; // bytes
  filesystemLimit: number; // bytes
  filesystemUtilization: number; // 0–100
  networkReceive: number; // cumulative bytes
  networkTransmit: number; // cumulative bytes
}

export interface ResourceUsageSummary {
  cpuAvg: number;
  cpuPeak: number;
  memoryPeak: number;
  memoryLimit: number;
  filesystemPeak: number;
  filesystemLimit: number;
  networkTotalReceive: number;
  networkTotalTransmit: number;
}

export interface JobResourceUsage {
  points: ResourceUsagePoint[];
  summary: ResourceUsageSummary;
  sampleIntervalSeconds: number;
}

/** A job's highest resource use, each as a share (0 to 1) of what its runner had. */
export interface JobResourcePeak {
  cpu: number | null;
  memory: number | null;
  disk: number | null;
}

/** How high a job's use went across its runs, as shares (0 to 1) of its runner. */
export interface PeakSpread {
  /** The middle run's peak. */
  median: number;
  /** The highest peak of any run. */
  max: number;
}

/** A job's runner and how much of it the job used, over the runs that reported usage. */
export interface JobResources {
  jobName: string;
  /** Job runs in the range, skipped ones left out. */
  runs: number;
  /** Those of them that reported usage, from the Everr action. */
  measured: number;
  /** The runner type of the latest run when its price is known: "Linux 2-core", "Self-Hosted", ...; empty otherwise. */
  runner: string;
  /** The latest run's runner labels, comma-separated. */
  labels: string;
  /** The size of the runner of the latest measured run. */
  cores: number | null;
  memoryBytes: number | null;
  cpu: PeakSpread | null;
  memory: PeakSpread | null;
  disk: PeakSpread | null;
}
