import type * as AppEnv from "@everr/app/env";
import { organization } from "@everr/app/db/schema";
import {
  createTestDatabase,
  type TestDatabase,
} from "@everr/app/server/alerting/testing/pglite-database";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { cloudTestMigrations } from "../testing/migrations";

// A Cloud ClickHouse with this checkout's migrations applied, whose app_ro and
// app_admin passwords are `dev`, as scripts/dev/compose.yaml's clickhouse-cloud
// has them. chDB has no users, grants or row policies, so tenant isolation
// and the SQL API's read-only profile can only be shown on a server.
const server = process.env.EVERR_CLICKHOUSE_TEST_URL;

let fixture: TestDatabase;
vi.mock("@everr/app/db/client", () => ({
  get db() {
    return fixture.db;
  },
}));

vi.mock("@everr/app/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof AppEnv>();
  return {
    env: {
      ...env,
      CLICKHOUSE_URL: server ?? env.CLICKHOUSE_URL,
      CLICKHOUSE_PASSWORD: "dev",
      CLICKHOUSE_ADMIN_PASSWORD: "dev",
    },
  };
});

vi.unmock("@everr/app/lib/clickhouse");

const { query, querySqlApi } = await import("@everr/app/lib/clickhouse");
const { storeSourceMap } = await import("@everr/app/data/source-maps/store");
const { deprovisionSqlApiOrgUser, provisionSqlApiOrgUser } = await import("./provisioning");

const run = Date.now().toString(36);
const ORG_A = `sourcemaps-${run}-a`;
const ORG_B = `sourcemaps-${run}-b`;

const MAP = JSON.stringify({
  version: 3,
  sources: ["../src/checkout.ts"],
  names: ["submitOrder"],
  mappings: "AAAAA",
});
const STACK = "Error: payment declined\n    at e (https://shop.example/assets/index-77aa.js:1:1)";
const SYMBOLICATE = `SELECT file, name FROM app.symbolicate(service = 'shop', version = '', stack = {stack:String})`;

describe.skipIf(!server)("source maps on a Cloud ClickHouse", () => {
  beforeAll(async () => {
    fixture = await createTestDatabase(cloudTestMigrations);
    await fixture.db
      .insert(organization)
      .values([ORG_A, ORG_B].map((id) => ({ id, name: id, slug: id, createdAt: new Date() })));
    for (const org of [ORG_A, ORG_B]) await provisionSqlApiOrgUser(org);
    await storeSourceMap({
      organizationId: ORG_A,
      service: "shop",
      bundlePath: "/assets/index-77aa.js",
      version: "",
      repository: "github.com/example/shop",
      revision: "9c1d2e3",
      mapDir: "web/dist",
      map: MAP,
    });
  });

  afterAll(async () => {
    for (const org of [ORG_A, ORG_B]) await deprovisionSqlApiOrgUser(org);
    await fixture?.close();
  });

  it("resolves an organization's frames through the SQL API, read-only", async () => {
    expect(await querySqlApi(SYMBOLICATE, ORG_A, { stack: STACK })).toEqual([
      { file: "web/src/checkout.ts", name: "submitOrder" },
    ]);
    expect(await querySqlApi("SELECT getSetting('readonly') AS readonly", ORG_A)).toEqual([
      { readonly: 1 },
    ]);
  });

  it("never shows one organization another's maps", async () => {
    expect(await querySqlApi(SYMBOLICATE, ORG_B, { stack: STACK })).toEqual([
      { file: "", name: "" },
    ]);
    expect(await query(SYMBOLICATE, ORG_B, { stack: STACK })).toEqual([{ file: "", name: "" }]);
    for (const table of ["source_maps", "source_map_segments"]) {
      expect(await querySqlApi(`SELECT count() AS n FROM app.${table}`, ORG_B)).toEqual([{ n: 0 }]);
    }
  });

  it("resolves the app's own reads for the organization that uploaded", async () => {
    expect(await query(SYMBOLICATE, ORG_A, { stack: STACK })).toEqual([
      { file: "web/src/checkout.ts", name: "submitOrder" },
    ]);
  });
});
