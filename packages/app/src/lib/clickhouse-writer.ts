import { Readable } from "node:stream";
import { storage } from "@composition/storage";
import { env } from "#app/env/index.ts";
import { createClient } from "#app/lib/clickhouse-client.ts";
import { CLICKHOUSE_ADMIN_USER, CLICKHOUSE_APP_DATABASE } from "#app/lib/clickhouse-names.ts";
import { instrumentClickhouseOperation } from "#app/telemetry/clickhouse.ts";

const clickhouseAdmin = createClient({
  url: env.CLICKHOUSE_URL,
  username: CLICKHOUSE_ADMIN_USER,
  password: env.CLICKHOUSE_ADMIN_PASSWORD,
  database: CLICKHOUSE_APP_DATABASE,
  keep_alive: { idle_socket_ttl: 8000 },
});

type InsertSettings = Parameters<typeof clickhouseAdmin.insert>[0]["clickhouse_settings"];

export async function insertRows<T extends { organizationId: string }>(
  table: string,
  rows: T[],
  clickhouse_settings?: InsertSettings,
): Promise<void> {
  if (rows.length === 0) return;

  const values = rows.map(({ organizationId, ...row }) => {
    const tenantId = storage.telemetryTenantId(organizationId);
    return tenantId === undefined ? row : { ...row, tenant_id: tenantId };
  });

  await instrumentClickhouseOperation({ client: "admin", operation: "INSERT" }, () =>
    clickhouseAdmin.insert({
      table,
      values,
      format: "JSONEachRow",
      clickhouse_settings,
    }),
  );
}

/**
 * Insert one organization's rows in a single request, serializing each row as
 * it is sent instead of holding them all as JSON first.
 */
export async function insertRowStream(
  table: string,
  organizationId: string,
  rows: Iterable<Record<string, unknown>>,
  clickhouse_settings?: InsertSettings,
): Promise<void> {
  const tenantId = storage.telemetryTenantId(organizationId);
  const values = Readable.from(
    (function* () {
      for (const row of rows) yield tenantId === undefined ? row : { ...row, tenant_id: tenantId };
    })(),
  );
  await instrumentClickhouseOperation({ client: "admin", operation: "INSERT" }, () =>
    clickhouseAdmin.insert({ table, values, format: "JSONEachRow", clickhouse_settings }),
  );
}

export type AdminCommandOptions = Omit<Parameters<typeof clickhouseAdmin.command>[0], "query">;

export function adminCommand(query: string, options: AdminCommandOptions = {}) {
  return instrumentClickhouseOperation({ client: "admin", operation: "QUERY" }, () =>
    clickhouseAdmin.command({ query, ...options }),
  );
}
