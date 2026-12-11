import {
  ErrorAttributeKeysInputSchema,
  ErrorAttributeValuesInputSchema,
  ErrorsRepository,
  GetErrorIssueInputSchema,
  ListErrorServicesInputSchema,
  type ResolvedFrame,
  SearchErrorIssuesInputSchema,
  type SqlClient,
  SymbolicateStackInputSchema,
} from "@everr/telemetry-explorer/errors";
import { createAuthenticatedServerFn } from "#app/lib/serverFn.ts";

function repoFromContext(clickhouse: {
  query: <T>(sql: string, params?: Record<string, unknown>) => Promise<T[]>;
}) {
  const client: SqlClient = {
    execute: (sql, params) => clickhouse.query(sql, params),
  };
  return new ErrorsRepository(client);
}

export const searchErrorIssues = createAuthenticatedServerFn({ method: "GET" })
  .validator(SearchErrorIssuesInputSchema)
  .handler(({ data, context: { clickhouse } }) => repoFromContext(clickhouse).searchIssues(data));

export const getErrorIssue = createAuthenticatedServerFn({ method: "GET" })
  .validator(GetErrorIssueInputSchema)
  .handler(({ data, context: { clickhouse } }) => repoFromContext(clickhouse).getIssue(data));

export const listErrorServices = createAuthenticatedServerFn({ method: "GET" })
  .validator(ListErrorServicesInputSchema)
  .handler(({ data, context: { clickhouse } }) => repoFromContext(clickhouse).listServices(data));

export const getErrorAttributeKeys = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(ErrorAttributeKeysInputSchema)
  .handler(({ data, context: { clickhouse } }) => repoFromContext(clickhouse).attributeKeys(data));

export const getErrorAttributeValues = createAuthenticatedServerFn({
  method: "GET",
})
  .validator(ErrorAttributeValuesInputSchema)
  .handler(({ data, context: { clickhouse } }) =>
    repoFromContext(clickhouse).attributeValues(data),
  );

type SymbolicateRow = {
  fn: string;
  url: string;
  line: number;
  col: number;
  file: string;
  orig_line: number;
  orig_col: number;
  function: string;
  repository: string;
  revision: string;
};

// POST: a stack trace can be longer than a URL may be.
export const symbolicateErrorStack = createAuthenticatedServerFn({ method: "POST" })
  .validator(SymbolicateStackInputSchema)
  .handler(async ({ data, context: { clickhouse } }): Promise<ResolvedFrame[]> => {
    const rows = await clickhouse.query<SymbolicateRow>(
      `SELECT fn, url, line, col, file, orig_line, orig_col, \`function\`, repository, revision
      FROM app.symbolicate(service = {service:String}, version = {version:String}, stack = {stack:String})
      ORDER BY frame`,
      data,
    );
    return rows.map(({ orig_line, orig_col, ...frame }) => ({
      ...frame,
      origLine: orig_line,
      origCol: orig_col,
    }));
  });
