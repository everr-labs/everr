import { bucketSeconds } from "@everr/ui/lib/bucket";
import { parseExactTimeRange } from "@everr/ui/lib/time-range";
import type {
  AttributeKey,
  AttributeKeysInput,
  AttributeValuesInput,
} from "../../attribute-filter/schemas";
import { normalizeTimestampToUtc } from "../../logs/util/timestamp";
import { validateTableName } from "../../sql/table";
import { bucketMs, bucketStarts } from "./buckets";
import { type ProfileStackRow, rowToStack } from "../model/flame-tree";
import type { ProfileSource } from "../model/source-link";
import type { ProfileVersion } from "../model/versions";
import type { SqlClient } from "./client";
import {
  PROFILE_EXAMPLE_TRACE_LIMIT,
  PROFILE_HISTOGRAM_BUCKETS,
  PROFILE_STACK_LIMIT,
  PROFILES_ATTRIBUTE_SOURCES,
  type ProfileExampleTracesInput,
  type ProfiledSpansInput,
  type ProfileFilterInput,
  PROFILE_TIMELINE_SAMPLE_LIMIT,
  type ProfileHistogramInput,
  type ProfileServicesInput,
  type ProfileSpanTimelineInput,
  type ProfileStacksInput,
} from "./schemas";
import type {
  ProfileExampleTrace,
  ProfileHistogramBucket,
  ProfileSpanTimeline,
  ProfileStacks,
  SampleTypeOption,
} from "./types";
import { RELEASE_SQL, resolvedFramesSql, sourceMapFramesSql, withSourceMaps } from "./source-maps";
import { buildProfileWhere, profileAttributeColumn } from "./where";

// A sample without values is weighted by its timestamps: each one is an
// observation. `length` is unsigned, so cast it to match arraySum(Int64).
const SAMPLE_WEIGHT_SQL =
  "if(empty(Values), toInt64(length(TimestampsUnixNano)), arraySum(Values))";

// StackHash covers only function and file names, so minified browser functions
// that share a name (`e`, anonymous) hash alike. A browser frame's file is its
// script URL and its address is its column; this key adds that position for
// browser frames only, so other profilers group exactly as StackHash does.
const SCRIPT_POSITIONS_SQL =
  "arrayMap((f, l, a) -> if(match(f, '^https?://'), (l, a), (0, toUInt64(0))), FileNames, LineNumbers, Addresses)";

/**
 * Snapshot types describe what is live at one instant, not what happened over
 * the profile's window, so their weights average across profiles instead of
 * adding up. pprof names them `inuse_*`.
 */
function isSnapshotSampleType(sampleType: string): boolean {
  return sampleType.startsWith("inuse_");
}

const ATTRIBUTE_KEY_LIMIT = 200;
const ATTRIBUTE_VALUE_LIMIT = 100;
const VERSION_LIMIT = 100;

type StackRowRaw = ProfileStackRow & {
  repository: string;
  revision: string;
  totalValue: string | number;
  stackCount: string | number;
  snapshots: string | number;
};

export class ProfilesRepository {
  private readonly tableName: string;
  private readonly sourceMaps: boolean;

  constructor(
    private readonly client: SqlClient,
    options: ProfilesRepositoryOptions = {},
  ) {
    this.tableName = options.tableName ?? "profiles";
    this.sourceMaps = options.sourceMaps ?? false;
    validateTableName(this.tableName);
  }

  /** Services with profiles in the range, for the shared Service filter. */
  async listServices(input: ProfileServicesInput): Promise<string[]> {
    const where = buildProfileWhere({ timeRange: input.timeRange, attributes: [], showIdle: true });
    const rows = await this.client.execute<{ serviceName: string }>(
      /* sql */ `
      SELECT DISTINCT ServiceName AS serviceName
      FROM ${this.tableName}
      WHERE ${where.clause}
      ORDER BY serviceName
    `,
      where.params,
    );
    return rows.map((row) => row.serviceName);
  }

  async listSampleTypes(input: ProfileFilterInput): Promise<SampleTypeOption[]> {
    // Every list that fills a filter (sample types, services, versions,
    // attribute keys and values) counts idle samples. Otherwise a range whose
    // CPU samples are all idle would not offer `cpu`, or the switch that shows them.
    const where = buildProfileWhere({ ...input, showIdle: true });
    return this.client.execute<SampleTypeOption>(
      /* sql */ `
      SELECT SampleType AS sampleType, SampleUnit AS sampleUnit
      FROM ${this.tableName}
      WHERE ${where.clause}
      GROUP BY sampleType, sampleUnit
      ORDER BY sampleType, sampleUnit
    `,
      where.params,
    );
  }

  async stacks(input: ProfileStacksInput): Promise<ProfileStacks> {
    const where = buildProfileWhere(input);
    const snapshot = isSnapshotSampleType(input.sampleType);
    // Aggregating per stack before the limit keeps the response bounded no
    // matter how many samples fall in the window; the window functions report
    // what the limit cut off.
    const query = /* sql */ `
      WITH
      ${
        snapshot
          ? `(
        SELECT greatest(uniqExact(ProfileId), 1)
        FROM ${this.tableName}
        WHERE ${where.clause}
      )`
          : "1"
      } AS snapshots,
      stacks AS (
        SELECT
          StackHash                        AS stackHash,
          ${SCRIPT_POSITIONS_SQL}          AS positions,${this.releaseColumn()}
          any(FunctionNames)               AS functionNames,
          any(FileNames)                   AS fileNames,
          any(LineNumbers)                 AS lineNumbers,
          any(MappingFileNames)            AS mappingFileNames,
          any(Addresses)                   AS addressValues,
          any(ResourceAttributes['vcs.repository.url.full']) AS repository,
          any(ResourceAttributes['vcs.ref.head.revision'])   AS revision,
          sum(${SAMPLE_WEIGHT_SQL})        AS weight
        FROM ${this.tableName}
        WHERE ${where.clause}
        GROUP BY StackHash, positions${this.releaseKey()}
        HAVING weight > 0
      )
      SELECT
        functionNames,
        fileNames,
        lineNumbers,
        mappingFileNames,
        arrayMap(a -> hex(a), addressValues) AS addresses,
        repository,
        revision,
        toString(round(weight / snapshots))  AS value,
        toString(round(sum(weight) OVER () / snapshots)) AS totalValue,
        count() OVER ()                      AS stackCount,
        snapshots${this.releaseKey()}
      FROM stacks
      ORDER BY weight DESC, stackHash, positions
      LIMIT {limit:UInt32}
    `;
    const rows = await this.client.execute<StackRowRaw>(
      this.sourceMaps
        ? withSourceMaps(query, this.tableName, where.clause, { sources: true })
        : query,
      {
        ...where.params,
        limit: input.limit ?? PROFILE_STACK_LIMIT,
      },
    );
    const first = rows[0];
    // Every stack of a deploy shares one revision, so the response carries
    // each distinct one once and the stacks point at it.
    const sources: ProfileSource[] = [];
    const sourceIndex = new Map<string, number>();
    const stacks = rows.map((row) => {
      const stack = rowToStack(row);
      if (!row.repository || !row.revision) return stack;
      const key = `${row.repository}\u0000${row.revision}`;
      let index = sourceIndex.get(key);
      if (index === undefined) {
        index = sources.length;
        sources.push({ repository: row.repository, revision: row.revision });
        sourceIndex.set(key, index);
      }
      return { ...stack, source: index };
    });
    return {
      stacks,
      totalValue: first ? Number(first.totalValue) : 0,
      stackCount: first ? Number(first.stackCount) : 0,
      ...(snapshot ? { snapshots: first ? Number(first.snapshots) : 0 } : {}),
      ...(sources.length > 0 ? { sources } : {}),
    };
  }

  /** `service.version` values, the most recently seen first. */
  async listVersions(input: ProfileFilterInput): Promise<ProfileVersion[]> {
    const where = buildProfileWhere({ ...input, versions: [], showIdle: true });
    const rows = await this.client.execute<{
      version: string;
      firstSeen: string;
      lastSeen: string;
    }>(
      /* sql */ `
      SELECT
        ResourceAttributes['service.version'] AS version,
        toString(min(Timestamp)) AS firstSeen,
        toString(max(Timestamp)) AS lastSeen
      FROM ${this.tableName}
      WHERE mapContains(ResourceAttributes, 'service.version')
        AND ${where.clause}
      GROUP BY version
      HAVING version != ''
      ORDER BY max(Timestamp) DESC
      LIMIT ${VERSION_LIMIT}
    `,
      where.params,
    );
    return rows.map((row) => ({
      version: row.version,
      firstSeen: normalizeTimestampToUtc(row.firstSeen),
      lastSeen: normalizeTimestampToUtc(row.lastSeen),
    }));
  }

  /** The spans whose samples ran a function, heaviest first. */
  async exampleTraces(input: ProfileExampleTracesInput): Promise<ProfileExampleTrace[]> {
    const where = buildProfileWhere(input);
    // With source maps the function is named as the flame graph shows it.
    const functionNames = this.sourceMaps
      ? resolvedFramesSql({
          service: "ServiceName",
          version: "ResourceAttributes['service.version']",
          functionNames: "FunctionNames",
          fileNames: "FileNames",
          lineNumbers: "LineNumbers",
          hexAddress: (i) => `hex(Addresses[${i}])`,
        }).functionNames
      : "FunctionNames";
    const rows = await this.client.execute<{
      traceId: string;
      spanId: string;
      serviceName: string;
      rootSpanName: string;
      value: string | number;
    }>(
      /* sql */ `${
        this.sourceMaps
          ? `
      WITH ${sourceMapFramesSql(this.tableName, where.clause)}`
          : ""
      }
      SELECT
        TraceId AS traceId,
        SpanId AS spanId,
        any(ServiceName) AS serviceName,
        any(SampleAttributes['everr.root_span.name']) AS rootSpanName,
        toString(sum(${SAMPLE_WEIGHT_SQL})) AS value
      FROM ${this.tableName}
      WHERE TraceId != ''
        AND has(${functionNames}, {functionName:String})
        AND ${where.clause}
      GROUP BY traceId, spanId
      ORDER BY sum(${SAMPLE_WEIGHT_SQL}) DESC, traceId, spanId
      LIMIT {limit:UInt32}
    `,
      {
        ...where.params,
        functionName: input.functionName,
        limit: input.limit ?? PROFILE_EXAMPLE_TRACE_LIMIT,
      },
    );
    return rows.map((row) => ({ ...row, value: Number(row.value) }));
  }

  /** Sample weight over time, every bucket of the range present so gaps show. */
  async histogram(input: ProfileHistogramInput): Promise<ProfileHistogramBucket[]> {
    const where = buildProfileWhere(input);
    const { fromDate, toDate } = parseExactTimeRange(input.timeRange);
    const intervalSeconds = bucketSeconds(
      fromDate,
      toDate,
      input.buckets ?? PROFILE_HISTOGRAM_BUCKETS,
    );
    const rows = await this.client.execute<{ bucket: string; value: string | number }>(
      /* sql */ `
      SELECT
        toStartOfInterval(toDateTime(Timestamp), INTERVAL ${intervalSeconds} SECOND) AS bucket,
        toString(${
          isSnapshotSampleType(input.sampleType)
            ? `round(sum(${SAMPLE_WEIGHT_SQL}) / uniqExact(ProfileId))`
            : `sum(${SAMPLE_WEIGHT_SQL})`
        }) AS value
      FROM ${this.tableName}
      WHERE ${where.clause}
      GROUP BY bucket
      ORDER BY bucket ASC
    `,
      where.params,
    );
    return fillBuckets(rows, fromDate, toDate, intervalSeconds);
  }

  /** The ids of a trace's spans that have samples linked to them. */
  async profiledSpans(input: ProfiledSpansInput): Promise<string[]> {
    const where = buildProfileWhere({
      timeRange: input.timeRange,
      traceId: input.traceId,
      attributes: [],
    });
    const rows = await this.client.execute<{ spanId: string }>(
      /* sql */ `
      SELECT DISTINCT SpanId AS spanId
      FROM ${this.tableName}
      WHERE ${where.clause}
        AND SpanId != ''
    `,
      where.params,
    );
    return rows.map((row) => row.spanId);
  }

  /**
   * The span's samples one timestamp at a time, grouped by stack, so the
   * timeline can show what ran when. Rows without timestamps, from profilers
   * that only aggregate, are left out.
   */
  async spanTimeline(input: ProfileSpanTimelineInput): Promise<ProfileSpanTimeline> {
    const where = buildProfileWhere({
      timeRange: input.timeRange,
      traceId: input.traceId,
      spanId: input.spanId,
      sampleType: input.sampleType,
      sampleUnit: input.sampleUnit,
      attributes: [],
    });
    const limit = input.limit ?? PROFILE_TIMELINE_SAMPLE_LIMIT;
    const query = /* sql */ `
      WITH samples AS (
        SELECT
          StackHash AS stackHash,
          FunctionNames,
          FileNames,
          LineNumbers,
          MappingFileNames,
          Addresses,
          ${SCRIPT_POSITIONS_SQL} AS positions,${this.releaseColumn()}
          if(PeriodUnit = 'nanoseconds', Period, 0) AS period,
          arrayJoin(TimestampsUnixNano) AS ts
        FROM ${this.tableName}
        WHERE ${where.clause}
          AND notEmpty(TimestampsUnixNano)
        ORDER BY ts
        LIMIT {limit:UInt32}
      )
      SELECT
        any(FunctionNames)                       AS functionNames,
        any(FileNames)                           AS fileNames,
        any(LineNumbers)                         AS lineNumbers,
        any(MappingFileNames)                    AS mappingFileNames,
        arrayMap(a -> hex(a), any(Addresses))    AS addresses,
        toString(count())                        AS value,
        arrayMap(t -> toString(t), arraySort(groupArray(ts))) AS timestampsNs,
        max(period)                              AS periodNs${this.releaseKey()}
      FROM samples
      GROUP BY stackHash, positions${this.releaseKey()}
      ORDER BY count() DESC, stackHash, positions
    `;
    const rows = await this.client.execute<
      ProfileStackRow & { timestampsNs: string[]; periodNs: string | number }
    >(
      this.sourceMaps
        ? withSourceMaps(query, this.tableName, where.clause, { sources: false })
        : query,
      {
        ...where.params,
        limit,
      },
    );
    const stacks = rows.map((row) => ({ ...rowToStack(row), timestampsNs: row.timestampsNs }));
    const sampleCount = stacks.reduce((sum, stack) => sum + stack.value, 0);
    return {
      stacks,
      periodNs: rows.reduce((max, row) => Math.max(max, Number(row.periodNs)), 0),
      truncated: sampleCount >= limit,
    };
  }

  /** With source maps, browser stacks group by the release that picks their maps. */
  private releaseColumn(): string {
    return this.sourceMaps ? `\n          ${RELEASE_SQL} AS release,` : "";
  }

  private releaseKey(): string {
    return this.sourceMaps ? ", release" : "";
  }

  async attributeKeys(input: AttributeKeysInput): Promise<AttributeKey[]> {
    const where = buildProfileWhere({ timeRange: input.timeRange, attributes: [], showIdle: true });
    // One scan per source, each capped on its own, so a wide sample attribute
    // set cannot crowd out the resource keys.
    const selects = PROFILES_ATTRIBUTE_SOURCES.map(
      (source) => /* sql */ `
        SELECT key, '${source}' AS source FROM (
          SELECT DISTINCT arrayJoin(mapKeys(${profileAttributeColumn(source)})) AS key
          FROM ${this.tableName}
          WHERE ${where.clause}
          ORDER BY key
          LIMIT ${ATTRIBUTE_KEY_LIMIT}
        )
        WHERE key != ''`,
    );
    return this.client.execute<AttributeKey>(selects.join("\n        UNION ALL"), where.params);
  }

  async attributeValues(input: AttributeValuesInput): Promise<string[]> {
    const where = buildProfileWhere({ timeRange: input.timeRange, attributes: [], showIdle: true });
    const column = profileAttributeColumn(input.source);
    const search = input.search?.trim();
    const rows = await this.client.execute<{ value: string }>(
      /* sql */ `
      SELECT DISTINCT ${column}[{key:String}] AS value
      FROM ${this.tableName}
      WHERE mapContains(${column}, {key:String})
        AND ${where.clause}${search ? "\n        AND positionCaseInsensitive(value, {search:String}) > 0" : ""}
      ORDER BY value
      LIMIT ${ATTRIBUTE_VALUE_LIMIT}
    `,
      { ...where.params, key: input.key, ...(search ? { search } : {}) },
    );
    return rows.map((row) => row.value).filter((value) => value !== "");
  }
}

function fillBuckets(
  rows: { bucket: string; value: string | number }[],
  fromDate: Date,
  toDate: Date,
  intervalSeconds: number,
): ProfileHistogramBucket[] {
  const values = new Map(rows.map((row) => [bucketMs(row.bucket), Number(row.value)]));
  return bucketStarts(fromDate, toDate, intervalSeconds).map(({ ms, timestamp, endTimestamp }) => ({
    timestamp,
    endTimestamp,
    value: values.get(ms) ?? 0,
  }));
}

export interface ProfilesRepositoryOptions {
  tableName?: string;
  /**
   * Resolve browser frames through the source maps in `source_maps` and
   * `source_map_segments`, which only the App stores.
   */
  sourceMaps?: boolean;
}

export type ProfilesRepositoryLike = Pick<
  ProfilesRepository,
  | "listServices"
  | "listSampleTypes"
  | "stacks"
  | "listVersions"
  | "exampleTraces"
  | "histogram"
  | "spanTimeline"
  | "profiledSpans"
  | "attributeKeys"
  | "attributeValues"
>;
