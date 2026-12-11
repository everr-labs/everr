import type {
  AttributeKey,
  AttributeKeysInput,
  AttributeValuesInput,
} from "../../attribute-filter/schemas";
import {
  type AttributeKeyRowRaw,
  buildAttributeKeysQuery,
  decodeAttributeKeyRows,
} from "../../attribute-filter/sql/keys";
import {
  type AttributeValueRowRaw,
  buildAttributeValuesQuery,
  decodeAttributeValueRows,
} from "../../attribute-filter/sql/values";
import { flattenAttributes } from "../../sql/json-attributes";
import { ERRORS_ATTRIBUTE_SOURCES, errorsAttributeColumn } from "../sql/attribute-columns";
import { EXCEPTION_LOG_FILTER_SQL } from "../sql/fingerprint";
import { buildOccurrencesQuery, buildServicesQuery, buildSummaryQuery } from "../sql/issues";
import type { SqlClient } from "./client";
import type {
  GetErrorIssueInput,
  ListErrorServicesInput,
  SearchErrorIssuesInput,
  SymbolicateStackInput,
} from "./schemas";
import type {
  ErrorIssueDetail,
  ErrorIssueSummary,
  ErrorIssuesResult,
  ErrorOccurrence,
  ResolvedFrame,
} from "./types";

type ErrorIssueSummaryRow = Omit<ErrorIssueSummary, "occurrenceCount" | "traceCount" | "trend"> & {
  occurrenceCount: string | number;
  traceCount: string | number;
  trend?: (string | number)[];
};

type ErrorOccurrenceRow = Omit<
  ErrorOccurrence,
  "timestampRank" | "resourceAttributes" | "logAttributes" | "scopeAttributes"
> & {
  timestampRank?: string | number;
  resourceAttributes: unknown;
  logAttributes: unknown;
  scopeAttributes: unknown;
};

type ServiceRow = { serviceName: string };

function mapSummary(row: ErrorIssueSummaryRow): ErrorIssueSummary {
  return {
    ...row,
    occurrenceCount: Number(row.occurrenceCount),
    traceCount: Number(row.traceCount),
    trend: (row.trend ?? []).map(Number),
  };
}

function mapOccurrence(row: ErrorOccurrenceRow): ErrorOccurrence {
  return {
    ...row,
    timestampRank: row.timestampRank === undefined ? 1 : Number(row.timestampRank),
    resourceAttributes: flattenAttributes(row.resourceAttributes),
    logAttributes: flattenAttributes(row.logAttributes),
    scopeAttributes: flattenAttributes(row.scopeAttributes),
  };
}

export interface ErrorsRepositoryOptions {
  tableName?: string;
}

export class ErrorsRepository {
  private readonly tableName: string;

  constructor(
    private readonly client: SqlClient,
    options: ErrorsRepositoryOptions = {},
  ) {
    this.tableName = options.tableName ?? "logs";
  }

  async searchIssues(input: SearchErrorIssuesInput): Promise<ErrorIssuesResult> {
    const { sql, params } = buildSummaryQuery(input, this.tableName);
    const rows = await this.client.execute<ErrorIssueSummaryRow>(sql, params);
    return { issues: rows.map(mapSummary) };
  }

  async getIssue(input: GetErrorIssueInput): Promise<ErrorIssueDetail> {
    const summaryQuery = buildSummaryQuery(
      {
        fromTs: input.fromTs,
        toTs: input.toTs,
        q: "",
        service: input.service,
        fingerprint: input.fingerprint,
        sort: "lastSeen",
        limit: 1,
        offset: 0,
        attributes: [],
        withRecording: input.withRecording,
      },
      this.tableName,
    );
    const occurrencesQuery = buildOccurrencesQuery(input, this.tableName);
    const [summaryRows, occurrenceRows] = await Promise.all([
      this.client.execute<ErrorIssueSummaryRow>(summaryQuery.sql, summaryQuery.params),
      this.client.execute<ErrorOccurrenceRow>(occurrencesQuery.sql, occurrencesQuery.params),
    ]);

    const summary = summaryRows[0] ? mapSummary(summaryRows[0]) : undefined;
    if (!summary) throw new Error("Error issue not found");

    const occurrences = occurrenceRows.map(mapOccurrence);
    const latest = occurrences[0];
    if (!latest) throw new Error("Error issue not found");

    return { summary, latest, occurrences };
  }

  async listServices(input: ListErrorServicesInput): Promise<string[]> {
    const { sql, params } = buildServicesQuery(
      { fromTs: input.fromTs, toTs: input.toTs, attributes: input.attributes },
      this.tableName,
    );
    const rows = await this.client.execute<ServiceRow>(sql, params);
    return rows.map((row) => row.serviceName).filter(Boolean);
  }

  async attributeKeys(input: AttributeKeysInput): Promise<AttributeKey[]> {
    const { sql, params } = buildAttributeKeysQuery(input, {
      tableName: this.tableName,
      sources: ERRORS_ATTRIBUTE_SOURCES,
      columnFor: errorsAttributeColumn,
      // Discovery must see the same rows the issue/services queries do —
      // exception logs only — so we never offer a key that yields no issues.
      rowPredicate: EXCEPTION_LOG_FILTER_SQL,
    });
    const rows = await this.client.execute<AttributeKeyRowRaw>(sql, params);
    return decodeAttributeKeyRows(rows);
  }

  async attributeValues(input: AttributeValuesInput): Promise<string[]> {
    const { sql, params } = buildAttributeValuesQuery(input, {
      tableName: this.tableName,
      columnFor: errorsAttributeColumn,
      // Same exception-log scope as the issue queries (see attributeKeys).
      rowPredicate: EXCEPTION_LOG_FILTER_SQL,
    });
    const rows = await this.client.execute<AttributeValueRowRaw>(sql, params);
    return decodeAttributeValueRows(rows);
  }
}

export type ErrorsRepositoryLike = Pick<
  ErrorsRepository,
  "searchIssues" | "getIssue" | "listServices" | "attributeKeys" | "attributeValues"
> & {
  /**
   * The frames of a stack trace, resolved through the source maps uploaded for
   * the service and version. Absent where no source maps are stored, and the
   * stack trace then shows only as the runtime wrote it.
   */
  symbolicateStack?: (input: SymbolicateStackInput) => Promise<ResolvedFrame[]>;
};
