export type ErrorSort = "lastSeen" | "count";

export type ErrorIssueSummary = {
  fingerprint: string;
  exceptionType: string;
  exceptionMessage: string;
  body: string;
  latestServiceName: string;
  services: string[];
  occurrenceCount: number;
  traceCount: number;
  firstSeen: string;
  lastSeen: string;
  latestTraceId: string;
  latestSpanId: string;
  latestTimestamp: string;
  /**
   * Occurrences per bucket over the queried range, oldest first. The range is
   * cut into ERROR_TREND_BUCKETS buckets of the same width.
   */
  trend: number[];
};

export type ErrorIssuesResult = {
  issues: ErrorIssueSummary[];
};

export type ErrorOccurrence = {
  timestampRank?: number;
  fingerprint: string;
  timestamp: string;
  serviceName: string;
  traceId: string;
  spanId: string;
  body: string;
  exceptionType: string;
  exceptionMessage: string;
  exceptionStacktrace: string;
  resourceAttributes: Record<string, string>;
  logAttributes: Record<string, string>;
  scopeAttributes: Record<string, string>;
};

/** One frame of a stack trace, with the place a source map gives it. */
export type ResolvedFrame = {
  /** The frame as the runtime printed it. */
  fn: string;
  url: string;
  line: number;
  col: number;
  /** The original repo-relative file, line and column. '' and 0 when no map resolved the frame. */
  file: string;
  origLine: number;
  origCol: number;
  /** The original function the frame is in, '' when the map does not say. */
  function: string;
  /** The repository and revision the map was built from, '' when not known. */
  repository: string;
  revision: string;
};

export type ErrorIssueDetail = {
  summary: ErrorIssueSummary;
  latest: ErrorOccurrence;
  occurrences: ErrorOccurrence[];
};

// Source-agnostic span shape for the related-trace panel. The web app maps its
// runs/CI spans into this; the local app maps telemetry trace spans into this.
export type RelatedSpan = {
  spanId: string;
  parentSpanId: string;
  name: string;
  durationMs: number;
  conclusion?: string;
  jobName?: string;
};
