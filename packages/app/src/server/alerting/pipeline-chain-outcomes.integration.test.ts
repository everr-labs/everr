import { eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";
import { ALERTING_DEFAULT_GROUP_INTERVAL_SECS } from "#app/data/alerting/delivery/defaults.ts";
import {
  ALERT_FLUSH_GROUP_TASK,
  ALERT_PROCESS_EVENT_TASK,
  ALERT_SEND_DELIVERY_TASK,
} from "#app/data/alerting/delivery/tasks.ts";
import { ALERT_EVALUATE_TASK } from "#app/data/alerting/scheduling/evaluation-jobs.server.ts";
import { expireSilence } from "#app/data/alerting/silences/repository.ts";
import {
  alertChannels,
  alertDeliveries,
  alertEvents,
  alertNotificationGroupEvents,
  alertSilences,
} from "#app/db/schema/index.ts";
import { deferSuppressedEvent } from "#app/server/alerting/delivery/suppression.ts";
import { alertTaskList } from "#app/server/alerting/runtime.ts";
import { deleteRule } from "#app/data/alerting/rules/repository.ts";
import {
  asDbExecutor,
  insertChannel,
  insertDirectRule,
  insertSilence,
  TEST_ACTOR,
  TEST_ORG,
} from "#app/server/alerting/testing/fixtures.ts";
import type * as SuppressionModule from "#app/server/alerting/delivery/suppression.ts";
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

// `after` runs right after one deferSuppressedEvent call returns, to place
// another job where the flush used to sit between its defer and its
// membership delete. `before` runs right before it, after the caller loaded
// its silences, to land a cancel in the gap before the defer transaction.
const deferHook = vi.hoisted(() => ({
  before: null as null | ((eventId: string) => Promise<void>),
  after: null as null | ((eventId: string) => Promise<void>),
}));
vi.mock("#app/server/alerting/delivery/suppression.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof SuppressionModule>();
  return {
    ...actual,
    deferSuppressedEvent: async (
      ...args: Parameters<typeof actual.deferSuppressedEvent>
    ): Promise<SuppressionModule.DeferOutcome> => {
      const before = deferHook.before;
      deferHook.before = null;
      if (before) await before(args[0].id);
      const outcome = await actual.deferSuppressedEvent(...args);
      const after = deferHook.after;
      deferHook.after = null;
      if (after) await after(args[0].id);
      return outcome;
    },
  };
});

const harness = registerAlertingHarness();

/** Run only the due jobs of one task, oldest first: a worker that has not
 *  reached the other queues yet. */
async function runOnly(task: string) {
  const run = alertTaskList[task];
  if (!run) throw new Error(`no task ${task}`);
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
    await run(job.payload, {} as never);
    await harness().db.execute(
      sql`DELETE FROM graphile_worker._private_jobs WHERE id = ${job.id}::bigint`,
    );
  }
}

const pages = () =>
  harness()
    .fetchCalls()
    .map((call) => JSON.stringify(call.body));

async function eventOf(eventType: "instance_fired" | "instance_resolved", service: string) {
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
    .filter((row) => row.notification_event_id === eventId && OUTCOMES.has(String(row.event_type)))
    .map((row) => row.event_type);

describe("alert notification chains each end in exactly one outcome", () => {
  it("pages a firing alert whose silence is canceled while the flush is deferring it", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().runDueJobs(); // fires and dispatches; the flush is not due yet
    const silence = await insertSilence(harness().db);

    deferHook.after = async () => {
      await expireSilence({ organizationId: TEST_ORG, actor: TEST_ACTOR }, silence.id);
      await runOnly(ALERT_PROCESS_EVENT_TASK);
    };
    harness().advance(10_000);
    await harness().runDueJobs();
    expect(deferHook.after).toBeNull(); // the hook ran

    for (let i = 0; i < 4; i++) {
      harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
      await harness().runDueJobs();
    }

    const fired = await eventOf("instance_fired", "checkout");
    expect(pages()).toHaveLength(1);
    expect(historyFor(fired.id)).toContain("delivery_succeeded");
  });

  it("pages a firing alert whose silence is canceled after the flush loaded it, before the defer", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().runDueJobs(); // fires and dispatches; the flush is not due yet
    const silence = await insertSilence(harness().db);

    deferHook.before = async () => {
      await expireSilence({ organizationId: TEST_ORG, actor: TEST_ACTOR }, silence.id);
      // The release finds no hold to wake: the defer has not committed.
      await runOnly(ALERT_PROCESS_EVENT_TASK);
    };
    harness().advance(10_000);
    await harness().runDueJobs();
    expect(deferHook.before).toBeNull(); // the hook ran

    // Well inside the silence's original hour: a hold would still be waiting.
    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    const fired = await eventOf("instance_fired", "checkout");
    expect(pages()).toHaveLength(1);
    expect(historyFor(fired.id)).toEqual(["delivery_succeeded"]);
  });

  it("pages a firing alert whose silence is canceled after processing loaded it, before the defer", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    const silence = await insertSilence(harness().db);

    // No release to run: it selects held events, and this one is not held
    // yet. Running the process queue here would only rerun the job in flight.
    deferHook.before = async () => {
      await expireSilence({ organizationId: TEST_ORG, actor: TEST_ACTOR }, silence.id);
    };
    await harness().runDueJobs(); // fires; processing loads the silence
    expect(deferHook.before).toBeNull(); // the hook ran

    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    const fired = await eventOf("instance_fired", "checkout");
    expect(pages()).toHaveLength(1);
    expect(historyFor(fired.id)).toEqual(["delivery_succeeded"]);
  });

  it("does not page an already announced alert again when its newcomer is silenced", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().fireAndFlush();
    expect(pages()).toHaveLength(1);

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

    expect(pages()).toHaveLength(1);
  });

  it("gives a member one terminal when its rule is deleted while the flush runs", async () => {
    const rule = await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([
      { service: "checkout", value: 42 },
      { service: "payments", value: 42 },
    ]);
    await harness().runDueJobs(); // both fire and join the group; the flush is not due yet
    await insertSilence(harness().db);

    // The silenced checkout gives the flush a point after its claim where the
    // delete lands: the group cascades away, and payments is left with no
    // channel to go to.
    deferHook.after = async () => {
      await deleteRule(TEST_ORG, rule.id, asDbExecutor(harness().db));
    };
    harness().advance(10_000);
    await harness().runDueJobs(); // the flush, then the delete's lifecycle projection
    expect(deferHook.after).toBeNull(); // the hook ran

    const payments = await eventOf("instance_fired", "payments");
    expect(pages()).toHaveLength(0);
    expect(historyFor(payments.id)).toEqual(["notification_suppressed"]);
  });

  it("gives a silenced member one terminal when its rule is deleted before the flush defers it", async () => {
    const rule = await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().runDueJobs(); // fires and joins the group; the flush is not due yet
    await insertSilence(harness().db);

    // After the flush claimed checkout and matched the silence, before its
    // defer: the delete cascades the group and ends the chain itself.
    deferHook.before = async () => {
      await deleteRule(TEST_ORG, rule.id, asDbExecutor(harness().db));
    };
    harness().advance(10_000);
    await harness().runDueJobs(); // the flush, then the delete's lifecycle projection
    expect(deferHook.before).toBeNull(); // the hook ran

    const checkout = await eventOf("instance_fired", "checkout");
    expect(pages()).toHaveLength(0);
    expect(historyFor(checkout.id)).toEqual(["notification_suppressed"]);
  });

  it("holds an alert under a silence that started on the worker's clock but not yet on the database's", async () => {
    // The harness keeps both clocks on one instant, so the skew is passed in:
    // the caller matched the silence at `workerNow`, 6s ahead of Postgres.
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await runOnly(ALERT_EVALUATE_TASK);
    const { id } = await insertSilence(harness().db, {
      startsAt: new Date(Date.now() + 5_000),
      endsAt: new Date(Date.now() + 3_600_000),
    });
    const [silence] = await harness()
      .db.select()
      .from(alertSilences)
      .where(eq(alertSilences.id, id));
    if (!silence) throw new Error("no silence");
    const fired = await eventOf("instance_fired", "checkout");
    const workerNow = new Date(Date.now() + 6_000);

    expect(await deferSuppressedEvent(fired, silence, workerNow)).toBe("held");
  });

  it("does not page a recovery for an alert that never paged", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    // The worker is backed up: the instance fires and resolves before the fire
    // is processed.
    await runOnly(ALERT_EVALUATE_TASK);
    harness().clickhouse.setSignal([]);
    harness().advance(60_000);
    await runOnly(ALERT_EVALUATE_TASK);
    await harness().fireAndFlush();

    const resolved = await eventOf("instance_resolved", "checkout");
    expect(pages()).toHaveLength(0);
    expect(historyFor(resolved.id)).toEqual(["notification_suppressed"]);
  });

  it("does not suppress a fire that was already paged when a silence later matches it", async () => {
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
    expect(historyFor(fired.id)).toEqual(["delivery_succeeded"]);
    expect(pages()).toHaveLength(1);
  });

  it("leaves no membership behind when a silence takes the resolve of a paged fire", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().fireAndFlush();
    expect(pages()).toHaveLength(1);

    harness().clickhouse.setSignal([]);
    harness().advance(60_000);
    await harness().runDueJobs(); // the resolve joins the group; pacing holds the flush
    await insertSilence(harness().db); // matches both the fire and its resolve
    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    const fired = await eventOf("instance_fired", "checkout");
    const resolved = await eventOf("instance_resolved", "checkout");
    expect(historyFor(fired.id)).toEqual(["delivery_succeeded"]);
    expect(historyFor(resolved.id)).toEqual(["notification_suppressed"]);
    // Nothing is left to claim the fire's row, so a row left behind would
    // block retention and idle-group cleanup until some other event joined.
    expect(await harness().db.select().from(alertNotificationGroupEvents)).toEqual([]);
    expect(pages()).toHaveLength(1);
  });

  it("does not page a fire as firing when a silence takes only its resolve", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().runDueJobs(); // fires and dispatches; the flush is not due yet
    harness().clickhouse.setSignal([]);
    harness().advance(60_000);
    await runOnly(ALERT_EVALUATE_TASK); // resolves
    await runOnly(ALERT_PROCESS_EVENT_TASK); // the resolve joins the unflushed fire's group
    // `status` is a label of the event, so this matches the resolve and not the fire.
    await insertSilence(harness().db, {
      matchers: [{ label: "status", op: "eq", value: "resolved" }],
    });
    await runOnly(ALERT_FLUSH_GROUP_TASK);
    await runOnly(ALERT_SEND_DELIVERY_TASK);

    const fired = await eventOf("instance_fired", "checkout");
    const resolved = await eventOf("instance_resolved", "checkout");
    expect(pages()).toHaveLength(0);
    expect(historyFor(fired.id)).toEqual(["notification_suppressed"]);
    expect(historyFor(resolved.id)).toEqual(["notification_suppressed"]);
    expect(await harness().db.select().from(alertNotificationGroupEvents)).toEqual([]);
  });

  it("keeps a paged fire out of a silenced flush while it still fires, and pages its resolve later", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().fireAndFlush();
    expect(pages()).toHaveLength(1);

    const silence = await insertSilence(harness().db); // matches checkout, resolves too
    harness().clickhouse.setSignal([
      { service: "checkout", value: 42 },
      { service: "payments", value: 42 },
    ]);
    harness().advance(60_000);
    await harness().runDueJobs(); // payments joins the group; pacing holds the flush
    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    const checkout = await eventOf("instance_fired", "checkout");
    const payments = await eventOf("instance_fired", "payments");
    expect(pages()).toHaveLength(2);
    expect(pages()[1]).toContain("payments");
    // No hold and no suppression: checkout was paged already and still fires.
    expect(historyFor(checkout.id)).toEqual(["delivery_succeeded"]);
    expect(historyFor(payments.id)).toEqual(["delivery_succeeded"]);
    // Its row stays, for the resolve to pair with.
    expect(
      await harness()
        .db.select()
        .from(alertNotificationGroupEvents)
        .where(eq(alertNotificationGroupEvents.eventId, checkout.id)),
    ).toHaveLength(1);

    await expireSilence({ organizationId: TEST_ORG, actor: TEST_ACTOR }, silence.id);
    harness().clickhouse.setSignal([{ service: "payments", value: 42 }]);
    harness().advance(60_000);
    await harness().runDueJobs(); // the resolve joins the group; pacing holds the flush
    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    const resolved = await eventOf("instance_resolved", "checkout");
    expect(pages()).toHaveLength(3);
    expect(pages()[2]).toContain("Resolved");
    expect(historyFor(resolved.id)).toEqual(["delivery_succeeded"]);
    expect(historyFor(checkout.id)).toEqual(["delivery_succeeded"]);
  });

  it("gives only the unpaged member a no_channels terminal when the rule's channel is gone", async () => {
    await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
    harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
    await harness().fireAndFlush();
    expect(pages()).toHaveLength(1);

    harness().clickhouse.setSignal([
      { service: "checkout", value: 42 },
      { service: "payments", value: 42 },
    ]);
    harness().advance(60_000);
    await harness().runDueJobs(); // payments joins the group; pacing holds the flush
    // As deleteChannel does: release the settled deliveries, then the channel.
    await harness().db.update(alertDeliveries).set({ channelId: null });
    await harness().db.delete(alertChannels).where(eq(alertChannels.organizationId, TEST_ORG));
    harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
    await harness().runDueJobs();

    const checkout = await eventOf("instance_fired", "checkout");
    const payments = await eventOf("instance_fired", "payments");
    expect(historyFor(payments.id)).toEqual(["notification_suppressed"]);
    expect(historyFor(checkout.id)).toEqual(["delivery_succeeded"]);
  });

  describe("a resolve is judged by the journal's record of its fire", () => {
    it("pages a lone resolve whose paged fire has left the group", async () => {
      await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
      harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
      await harness().fireAndFlush();
      expect(pages()).toHaveLength(1);

      // checkout resolves and payments fires in one evaluation. Payments is
      // processed and flushed first, while checkout's resolve is still queued,
      // so that flush finds a paged fire whose instance no longer fires and
      // takes its row out of the group.
      harness().clickhouse.setSignal([{ service: "payments", value: 42 }]);
      harness().advance(60_000);
      await runOnly(ALERT_EVALUATE_TASK);
      const payments = await eventOf("instance_fired", "payments");
      await alertTaskList[ALERT_PROCESS_EVENT_TASK]?.({ eventId: payments.id }, {} as never);
      harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
      await runOnly(ALERT_FLUSH_GROUP_TASK);
      await runOnly(ALERT_SEND_DELIVERY_TASK);
      expect(pages()).toHaveLength(2);
      const fired = await eventOf("instance_fired", "checkout");
      expect(
        await harness()
          .db.select()
          .from(alertNotificationGroupEvents)
          .where(eq(alertNotificationGroupEvents.eventId, fired.id)),
      ).toEqual([]);

      // Now the resolve is processed and flushed alone.
      await harness().runDueJobs();
      harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
      await harness().runDueJobs();

      const resolved = await eventOf("instance_resolved", "checkout");
      expect(historyFor(resolved.id)).toEqual(["delivery_succeeded"]);
      expect(pages()).toHaveLength(3);
      expect(pages()[2]).toContain("Resolved");
    });

    // A rule with a for-duration opens its episode on the pending row, which
    // is state-only, so the fire and its resolve carry an id no fire owns.
    it("pages the fire and the resolve of a rule that was pending first", async () => {
      await insertDirectRule(harness().db, { forSecs: 60, channelType: "slack" });
      harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
      await harness().runDueJobs(); // pending
      harness().advance(60_000);
      await harness().fireAndFlush();
      expect(pages()).toHaveLength(1);

      harness().clickhouse.setSignal([]);
      harness().advance(60_000);
      await harness().runDueJobs(); // the resolve joins the group; pacing holds the flush
      harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
      await harness().runDueJobs();

      const fired = await eventOf("instance_fired", "checkout");
      const resolved = await eventOf("instance_resolved", "checkout");
      expect(resolved.episodeId).toBe(fired.episodeId);
      expect(historyFor(fired.id)).toEqual(["delivery_succeeded"]);
      expect(historyFor(resolved.id)).toEqual(["delivery_succeeded"]);
      expect(pages()).toHaveLength(2);
    });

    it("does not page the resolve of a pending-first fire that never paged", async () => {
      await insertDirectRule(harness().db, { forSecs: 60, channelType: "slack" });
      harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
      await runOnly(ALERT_EVALUATE_TASK); // pending
      harness().advance(60_000);
      await runOnly(ALERT_EVALUATE_TASK); // fires; the worker has not processed it
      harness().clickhouse.setSignal([]);
      harness().advance(60_000);
      await runOnly(ALERT_EVALUATE_TASK); // resolves
      await harness().fireAndFlush();

      const fired = await eventOf("instance_fired", "checkout");
      const resolved = await eventOf("instance_resolved", "checkout");
      expect(pages()).toHaveLength(0);
      expect(historyFor(fired.id)).toEqual(["notification_suppressed"]);
      expect(historyFor(resolved.id)).toEqual(["notification_suppressed"]);
    });
  });

  describe("a fire dropped with no_channels is not counted as announced", () => {
    const CHANNEL = "oncall-channel";

    // The rule's only channel goes away before the first flush, so the fire
    // gets a no_channels terminal, and then the channel comes back.
    async function fireWhileChannelIsGone() {
      await insertDirectRule(harness().db, {
        forSecs: 0,
        channelType: "slack",
        channelName: CHANNEL,
      });
      harness().clickhouse.setSignal([{ service: "checkout", value: 42 }]);
      await harness().runDueJobs(); // fires and dispatches; the flush is not due yet
      await harness().db.delete(alertChannels).where(eq(alertChannels.organizationId, TEST_ORG));
      harness().advance(10_000);
      await harness().runDueJobs();
      const fired = await eventOf("instance_fired", "checkout");
      expect(historyFor(fired.id)).toEqual(["notification_suppressed"]);
      await insertChannel(harness().db, { name: CHANNEL, type: "slack" });
      return fired;
    }

    it("does not page a recovery for a fire that went nowhere", async () => {
      await fireWhileChannelIsGone();

      harness().clickhouse.setSignal([]);
      harness().advance(60_000);
      await harness().runDueJobs(); // the resolve joins the group; pacing holds the flush
      harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
      await harness().runDueJobs();

      const resolved = await eventOf("instance_resolved", "checkout");
      expect(pages()).toHaveLength(0);
      expect(historyFor(resolved.id)).toEqual(["notification_suppressed"]);
    });

    it("does not list that fire in the page of another instance", async () => {
      const fired = await fireWhileChannelIsGone();

      harness().clickhouse.setSignal([
        { service: "checkout", value: 42 },
        { service: "payments", value: 42 },
      ]);
      harness().advance(60_000);
      await harness().runDueJobs(); // payments joins the group; pacing holds the flush
      harness().advance(ALERTING_DEFAULT_GROUP_INTERVAL_SECS * 1_000);
      await harness().runDueJobs();

      const payments = await eventOf("instance_fired", "payments");
      expect(pages()).toHaveLength(1);
      expect(pages()[0]).not.toContain("checkout");
      expect(historyFor(payments.id)).toEqual(["delivery_succeeded"]);
      expect(historyFor(fired.id)).toEqual(["notification_suppressed"]);
    });
  });
});
