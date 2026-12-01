// @vitest-environment node

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { type MigratedChdbStore, openMigratedChdbStore } from "#app/testing/chdb-migrated-store.ts";

const SEGMENT_EVENT = "everr.browser.recording.segment";

let store: MigratedChdbStore;

beforeAll(() => {
  store = openMigratedChdbStore("everr-recordings-event-name-");
});

afterAll(() => {
  store.close();
});

describe("app.recordings EventName", () => {
  // clickhouseexporter reads the table's columns once, when the collector
  // starts. A collector that started before the table or its EventName column
  // existed inserts without that column for as long as it runs.
  it("names the Segment event when an insert leaves EventName out", () => {
    store.run(`INSERT INTO recordings (Timestamp, ServiceName, Body, ResourceAttributes, LogAttributes)
      FORMAT JSONEachRow
      ${JSON.stringify({
        Timestamp: "2026-11-15 10:00:00.000",
        ServiceName: "web",
        Body: "[]",
        ResourceAttributes: { "everr.tenant.id": "", "everr.retention.days": "30" },
        LogAttributes: { "everr.recording.stream.id": "a".repeat(16) },
      })}`);

    expect(
      store.run(
        `SELECT EventName FROM recordings WHERE stream_id = '${"a".repeat(16)}' FORMAT JSONEachRow`,
      ),
    ).toBe(JSON.stringify({ EventName: SEGMENT_EVENT }));
  });

  it("keeps the EventName an insert sends", () => {
    store.run(`INSERT INTO recordings (Timestamp, ServiceName, Body, ResourceAttributes, LogAttributes, EventName)
      FORMAT JSONEachRow
      ${JSON.stringify({
        Timestamp: "2026-11-15 10:00:00.000",
        ServiceName: "web",
        Body: "[]",
        ResourceAttributes: { "everr.tenant.id": "", "everr.retention.days": "30" },
        LogAttributes: { "everr.recording.stream.id": "b".repeat(16) },
        EventName: SEGMENT_EVENT,
      })}`);

    expect(
      store.run(
        `SELECT EventName FROM recordings WHERE stream_id = '${"b".repeat(16)}' FORMAT JSONEachRow`,
      ),
    ).toBe(JSON.stringify({ EventName: SEGMENT_EVENT }));
  });
});
