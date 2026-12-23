import { LogsRepository } from "@everr/telemetry-explorer/logs";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";

let store: MigratedChdbStore;

beforeAll(() => {
  store = openMigratedChdbStore("everr-logs-range-");
});

afterAll(() => {
  store?.close();
});

const repo = new LogsRepository({
  async execute<T>(sql: string, params: Record<string, unknown> = {}) {
    for (const [key, value] of Object.entries(params)) {
      const text = String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      store.run(`SET param_${key} = '${text}'`);
    }
    const rows = store.run(sql);
    return (rows ? rows.split("\n").map((line) => JSON.parse(line)) : []) as T[];
  },
});

function insertLog(timestamp: string, service: string) {
  store.run(
    `INSERT INTO logs FORMAT JSONEachRow\n${JSON.stringify({
      Timestamp: timestamp,
      ServiceName: service,
      Body: service,
      ResourceAttributes: { "service.name": service },
      ResourceAttributesKeys: ["service.name"],
    })}`,
  );
}

describe("Logs time range against ClickHouse", () => {
  it("includes the last second of the range and nothing after it", async () => {
    insertLog("2026-01-01 03:59:59.500000000", "before");
    insertLog("2026-01-01 04:59:59.500000000", "last-second");
    insertLog("2026-01-01 05:00:00.000000000", "after");
    const timeRange = { from: "2026-01-01T04:00:00.000Z", to: "2026-01-01T04:59:59.999Z" };
    const filters = { timeRange, levels: [], services: [], attributes: [] };

    const { logs } = await repo.explorer({ ...filters, limit: 50, offset: 0 });
    expect(logs.map((log) => log.body)).toEqual(["last-second"]);
    expect((await repo.totals(filters)).totalCount).toBe(1);
    expect(await repo.filterOptions({ timeRange })).toEqual({ services: ["last-second"] });
    expect(
      await repo.attributeValues({ timeRange, source: "resource", key: "service.name" }),
    ).toEqual(["last-second"]);
  });
});
