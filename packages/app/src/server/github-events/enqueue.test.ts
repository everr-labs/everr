import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createTestDatabase, type TestDatabase } from "../alerting/testing/pglite-database";
import type { WebhookJobData } from "./types";

const mocks = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("#app/db/client.ts", () => ({
  get db() {
    return mocks.database;
  },
}));

import { enqueueWebhookEvent } from "./enqueue";

const payload: WebhookJobData = {
  body: Buffer.from("{}", "utf8").toString("base64"),
  headers: { "x-github-event": ["workflow_run"] },
};
let fixture: TestDatabase;
beforeAll(async () => {
  fixture = await createTestDatabase();
  mocks.database = fixture.db;
});
afterAll(async () => fixture?.close());
beforeEach(async () => fixture.truncate());

async function jobs() {
  return (
    await fixture.db.execute(sql`
    SELECT t.identifier AS task_identifier, j.payload, j.key, j.max_attempts
    FROM graphile_worker._private_jobs j
    JOIN graphile_worker._private_tasks t ON t.id = j.task_id
    ORDER BY j.id
  `)
  ).rows;
}

describe("enqueueWebhookEvent", () => {
  it("persists the collector replay for one webhook", async () => {
    await enqueueWebhookEvent("delivery-1", payload);
    expect(await jobs()).toEqual([
      {
        task_identifier: "github-events/collector",
        payload,
        key: "github-events/collector:delivery-1",
        max_attempts: 10,
      },
    ]);
  });

  it("coalesces repeat deliveries while pending", async () => {
    await enqueueWebhookEvent("delivery-1", payload);
    await enqueueWebhookEvent("delivery-1", payload);
    expect(await jobs()).toHaveLength(1);
    await enqueueWebhookEvent("delivery-2", payload);
    expect(await jobs()).toHaveLength(2);
  });
});
