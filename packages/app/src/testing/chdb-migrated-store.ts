import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session } from "chdb";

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

/**
 * The Everr Cloud ClickHouse service keeps the setting defaults of this
 * version while its server version moves on, so test sessions use it too.
 * The local collector pins the same value (`CloudCompatibility` in
 * `collector/internal/localgateway/chdb`).
 */
export function newCloudCompatibleSession(dataDir: string): Session {
  const session = new Session(dataDir);
  session.query("SET compatibility = '25.10'");
  return session;
}

export function withoutTtl(statement: string): string {
  return statement.replace(/\nTTL [\s\S]*?(?=\nSETTINGS )/, "\n");
}

export interface MigratedChdbStore {
  run(sql: string): string;
  close(): void;
}

/**
 * A chDB session on a temp directory holding the schema both products share,
 * with `app` as the current database. The databases are created first, as
 * each product's setup does.
 */
export function openMigratedChdbStore(prefix: string): MigratedChdbStore {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  const session = newCloudCompatibleSession(dataDir);
  const run = (sql: string) => String(session.query(sql, "JSONEachRow") ?? "").trim();

  run("CREATE DATABASE IF NOT EXISTS otel");
  run("CREATE DATABASE IF NOT EXISTS app");
  for (const { sql } of [...sharedClickHouseMigrations].sort(byMigrationName)) {
    for (const statement of sqlStatements(sql)) {
      if (!isAccessControl(statement)) run(withoutTtl(statement));
    }
  }
  run("USE app");

  return {
    run,
    close() {
      session.cleanup();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
