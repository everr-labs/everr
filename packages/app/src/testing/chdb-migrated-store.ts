import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session } from "chdb";

import { statementParams } from "#app/db/clickhouse-migrations.ts";
import {
  byMigrationName,
  sharedClickHouseMigrations,
  sqlStatements,
} from "#app/db/clickhouse-sql.ts";

// Embedded chDB has no access management, so every statement that creates or
// grants access is skipped. These tests do not verify tenant isolation.
export function isAccessControl(statement: string): boolean {
  return /^\s*(GRANT|REVOKE|SET\s+(DEFAULT\s+)?ROLE|(CREATE|ALTER|DROP)\s+(USER|ROLE|(ROW\s+)?POLICY|(SETTINGS\s+)?PROFILE|QUOTA))\b/i.test(
    statement,
  );
}

export function withoutTtl(statement: string): string {
  return statement.replace(/\nTTL [\s\S]*?(?=\nSETTINGS )/, "\n");
}

export interface MigratedChdbStore {
  run(sql: string): string;
  /** `sql` with `{name:Type}` placeholders bound to `params`, one object per row. */
  query<T>(sql: string, params: Record<string, unknown>): T[];
  close(): void;
}

/**
 * A chDB session on a temp directory holding the schema both products share,
 * with `app` as the current database. The databases are created first, as
 * each product's setup does.
 */
export function openMigratedChdbStore(prefix: string): MigratedChdbStore {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  const session = new Session(dataDir);
  const run = (sql: string) => String(session.query(sql, "JSONEachRow") ?? "").trim();

  run("CREATE DATABASE IF NOT EXISTS otel");
  run("CREATE DATABASE IF NOT EXISTS app");
  for (const { name, sql } of [...sharedClickHouseMigrations].sort(byMigrationName)) {
    for (const statement of sqlStatements(sql)) {
      if (isAccessControl(statement)) continue;
      // The startup runner binds every statement it sends; one it cannot bind
      // stops the server, so it fails here too.
      statementParams(name, statement, {});
      run(withoutTtl(statement));
    }
  }
  run("USE app");

  return {
    run,
    query<T>(sql: string, params: Record<string, unknown>) {
      const out = String(session.queryBind(sql, params, "JSONEachRow") ?? "").trim();
      return out ? out.split("\n").map((line) => JSON.parse(line) as T) : [];
    },
    close() {
      session.cleanup();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
