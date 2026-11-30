// Replays of the AlertDelivery model's counterexamples against the real
// pipeline (pglite + chDB harness). Each case asserts the finding HAPPENS, so
// it passes while the bug exists and fails once it is fixed: that is the
// signal to update model/expected.txt and the Findings table in SKILL.md.
//
// scripts/replay.sh copies this file next to the pipeline tests as
// packages/app/src/server/alerting/formal-replay.integration.test.ts, runs it,
// and removes it. It is not part of the app's test suite.
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ALERTING_DEFAULT_GROUP_INTERVAL_SECS } from "#app/data/alerting/delivery/defaults.ts";
import { ALERT_PROCESS_EVENT_TASK } from "#app/data/alerting/delivery/tasks.ts";
import { ALERT_EVALUATE_TASK } from "#app/data/alerting/scheduling/evaluation-jobs.server.ts";
import { expireSilence } from "#app/data/alerting/silences/repository.ts";
import {
  alertEvents,
  alertInstances,
  alertNotificationGroupEvents,
} from "#app/db/schema/index.ts";
import { alertTaskList } from "#app/server/alerting/runtime.ts";
import {
  insertDirectRule,
  insertSilence,
  TEST_ACTOR,
  TEST_ORG,
} from "#app/server/alerting/testing/fixtures.ts";
import { registerAlertingHarness } from "#app/testing/alerting-harness.ts";

vi.mock("#app/db/client.ts", async () => {
  const { testDb, runInTransaction } = await import("#app/server/alerting/testing/db-proxy.ts");
  return { db: testDb, runInTransaction };
});
vi.mock("#app/lib/clickhouse.ts", async () => {
  const { clickhouseMock } = await import("#app/testing/test-clickhouse.ts");
  return clickhouseMock;
});
vi.mock("#app/lib/clickhouse-writer.ts", async () => {
  const { clickhouseMock } = await import("#app/testing/test-clickhouse.ts");
  return clickhouseMock;
});

// A hook that runs right after one deferSuppressedEvent call returns, to
// place another job between the flush's defer transaction and its membership
// delete (model actions FlushDeferCommits -> FlushDropsDeferredMembership).
const deferHook = vi.hoisted(() => ({
  after: null as null | ((eventId: string) => Promise<void>),
}));
vi.mock("#app/server/alerting/delivery/suppression.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("#app/server/alerting/delivery/suppression.ts")>();
  return {
    ...actual,
    deferSuppressedEvent: async (
      ...args: Parameters<typeof actual.deferSuppressedEvent>
    ): Promise<void> => {
      await actual.deferSuppressedEvent(...args);
      const hook = deferHook.after;
      deferHook.after = null;
      if (hook) await hook(args[0].id);
    },
  };
});

const harness = registerAlertingHarness();

/** Run only the due jobs of one task, oldest first: a worker that has not
 *  reached the other queues yet. */
async function runOnly(task: string) {
  for (;;) {
    const { rows } = await harness().db.execute<{ id: string; payload: unknown }>(sql`
      SELECT j.id::text AS id, j.payload AS payload
      FROM graphile_worker._private_jobs j
      JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = ${task} AND j.run_at <= now() AND j.attempts < j.max_attempts
      ORDER BY j.run_at, j.id
      LIMIT 1
    `);
    const job = rows[0];
    if (!job) return;
    await alertTaskList[task](job.payload, {} as never);
    await harness().db.execute(
      sql`DELETE FROM graphile_worker._private_jobs WHERE id = ${job.id}::bigint`,
    );
  }
}

const pages = () => harness().fetchCalls().map((call) => JSON.stringify(call.body));

async function eventOf(eventType: string, service: string) {
  const rows = await harness()
    .db.select()
    .from(alertEvents)
    .where(eq(alertEvents.eventType, eventType));
  const row = rows.find((event) => event.instanceLabels.service === service);
  if (!row) throw new Error(`no ${eventType} for ${service}`);
  return row;
}

const OUTCOMES = new Set([
  "notification_deferred",
  "notification_suppressed",
  "delivery_succeeded",
  "delivery_failed",
]);

/** The notification-chain rows ClickHouse holds for one journal event. */
const historyFor = (eventId: string) =>
  harness()
    .clickhouse.historyRows()
    .filter(
      (row) => row.notification_event_id === eventId && OUTCOMES.has(String(row.event_type)),
    )
    .map((row) => row.event_type);

describe("AlertDelivery model findings, replayed on the real pipeline", () => {
  // REPLAY_VERBOSE=1 prints what each case actually sent and recorded, so a
  // reader can see the bug rather than trust the assertions.
  afterEach(async () => {
    if (!process.env.REPLAY_VERBOSE) return;
    const sent = harness()
      .fetchCalls()
      .map((call, i) => {
        const text = JSON.stringify(call.body).match(/Everr alert: [^"\\]*(?:\\n[^"\\]*)*/)?.[0];
        return `  page ${i + 1}: ${(text ?? JSON.stringify(call.body)).replaceAll("\\n", " | ")}`;
      });
    const events = await harness().db.select().from(alertEvents);
    const chains = events
      .filter((event) => event.kind === "notifying")
      .map(
        (event) =>
          `  ${event.eventType} ${event.instanceLabels.service}: [${historyFor(event.id).join(", ")}]`,
      );
    console.log(
      ["slack messages sent:", ...(sent.length ? sent : ["  (none)"]), "chain outcomes:", ...chains].join("\n"),
    );
  });

  it("ResolveAfterFire: pages a recovery for an alert that never paged", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    // The evaluation fires; the worker is backed up and has not processed
    // the fire yet.
    await runOnly(ALERT_EVALUATE_TASK);
    harness().clickhouse.setSignal([]);
    harness().advance(60_000);
    await runOnly(ALERT_EVALUATE_TASK); // the instance resolves
    await harness().fireAndFlush(); // the backlog drains

    const fired = await eventOf("instance_fired", "checkout");
    expect(historyFor(fired.id)).toEqual(["notification_suppressed"]); // no_longer_firing
    expect(pages()).toHaveLength(1);
    expect(pages()[0]).toContain("1 resolved");
    expect(pages()[0]).not.toContain("firing");
  });

  it("NeverRepeats: a silenced newcomer re-sends the already-announced alert", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().fireAndFlush();
    expect(pages()).toHaveLength(1); // checkout firing

    harness().clickhouse.setSignal([
      { service: "checkout", value: 42 },
      { service: "payments", value: 42 },
    ]);
    harness().advance(60_000);
    await harness().runDueJobs(); // payments joins the group; pacing holds the flush
    await insertSilence(harness().db, {
      matchers: [{ label: "service", op: "eq", value: "payments" }],
    });
    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    expect(pages()).toHaveLength(2);
    expect(pages()[1]).toContain("checkout");
    expect(pages()[1]).not.toContain("payments");
  });

  it("OneOutcome: a paged fire also gets a suppression terminal", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().fireAndFlush();
    expect(pages()).toHaveLength(1);

    harness().clickhouse.setSignal([]);
    harness().advance(60_000);
    await harness().runDueJobs(); // the resolve joins the group; pacing holds the flush
    await insertSilence(harness().db); // matches service=checkout
    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    const fired = await eventOf("instance_fired", "checkout");
    const outcomes = historyFor(fired.id);
    expect(outcomes).toContain("delivery_succeeded");
    expect(outcomes).toContain("notification_suppressed");
  });

  it("ChainsEnd: a silence ending mid-flush loses a firing alert's page", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().runDueJobs(); // fires and dispatches; the flush is not due yet
    const silence = await insertSilence(harness().db);

    // The silence is canceled while the flush is between its defer
    // transaction and its membership delete; the release job runs there.
    deferHook.after = async () => {
      await expireSilence({ organizationId: TEST_ORG, actor: TEST_ACTOR }, silence.id);
      await runOnly(ALERT_PROCESS_EVENT_TASK);
    };
    harness().advance(10_000);
    await harness().runDueJobs();
    expect(deferHook.after).toBeNull(); // the hook ran

    // Hours later: past the old silence end, many evaluations, all drained.
    for (let i = 0; i < 4; i++) {
      harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
      await harness().runDueJobs();
    }

    const fired = await eventOf("instance_fired", "checkout");
    const [instance] = await harness().db.select().from(alertInstances);
    expect(instance.status).toBe("firing");
    expect(fired.processedAt).not.toBeNull();
    expect(
      await harness()
        .db.select()
        .from(alertNotificationGroupEvents)
        .where(and(eq(alertNotificationGroupEvents.eventId, fired.id))),
    ).toHaveLength(0);
    expect(historyFor(fired.id)).toEqual(["notification_deferred"]); // a hold, no outcome
    expect(pages()).toHaveLength(0);
  });
});
