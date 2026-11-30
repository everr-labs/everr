import { describe, expect, it, vi } from "vite-plus/test";
import { ALERT_DELIVERY_MAX_ATTEMPTS } from "#app/data/alerting/delivery/config.ts";
import {
  alertDeliveries,
  alertDeliveryEvents,
  alertEvaluations,
  alertEvents,
  alertInstances,
  alertNotificationGroupEvents,
  alertNotificationGroups,
  alertSilences,
} from "#app/db/schema/index.ts";
import { cleanupAlertingHistory } from "#app/server/alerting/maintenance/cleanup.ts";
import { insertDirectRule, insertSilence } from "#app/server/alerting/testing/fixtures.ts";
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

const harness = registerAlertingHarness();

const BREACHING = [{ service: "checkout", value: 42 }];
const DAY_MS = 24 * 60 * 60 * 1_000;

/** One incident, run to a standstill: fired, delivered, resolved, settled. */
async function runOneSettledIncident(): Promise<void> {
  harness().clickhouse.setSignal(BREACHING);
  await harness().fireAndFlush();
  harness().clickhouse.setSignal([]);
  for (let tick = 0; tick < 6; tick += 1) {
    harness().advance(60_000);
    await harness().runDueJobs();
  }
}

async function rowCounts() {
  const [evaluations, events, deliveries, deliveryLinks, groups, instances, silences] =
    await Promise.all([
      harness().db.select().from(alertEvaluations),
      harness().db.select().from(alertEvents),
      harness().db.select().from(alertDeliveries),
      harness().db.select().from(alertDeliveryEvents),
      harness().db.select().from(alertNotificationGroups),
      harness().db.select().from(alertInstances),
      harness().db.select().from(alertSilences),
    ]);
  return {
    evaluations: evaluations.length,
    events: events.length,
    deliveries: deliveries.length,
    deliveryLinks: deliveryLinks.length,
    groups: groups.length,
    instances: instances.length,
    silences: silences.length,
  };
}

/**
 * Retention, against a real PostgreSQL.
 *
 * `cleanupAlertingHistory` is six batched deletes in one transaction, and
 * every one of them is a `ctid` batch under `FOR UPDATE ... SKIP LOCKED`
 * guarded by correlated `NOT EXISTS` clauses. None of that had ever run: the
 * cases for it drove a `db.transaction` double, which cannot enforce a
 * foreign key, cannot evaluate a guard, and returns whatever row count it was
 * told to. Here the rows come from the pipeline itself, so a guard that
 * matches nothing deletes a live notification and a delete in the wrong order
 * raises.
 *
 * The ClickHouse side of retention is not in scope: that is a TTL on
 * `app.alert_events`, and the embedded engine evaluates TTL against the
 * machine clock rather than this suite's (testing/chdb-database.ts), so the
 * clause is stripped and nothing here may claim anything about it.
 */
describe("the alerting pipeline's retention", () => {
  it("leaves a settled incident alone inside its windows, then collects it whole once every window has passed", async () => {
    await insertDirectRule(harness().db, {
      forSecs: 0,
      channelType: "webhook",
    });
    // Matches nothing here, so it only adds a silence row to the windows
    // under test without holding the incident's notifications.
    await insertSilence(harness().db, {
      matchers: [{ label: "service", op: "eq", value: "unrelated" }],
    });
    await runOneSettledIncident();

    const before = await rowCounts();
    expect(before.evaluations).toBeGreaterThan(0);
    expect(before.events).toBeGreaterThan(0);
    expect(before.deliveries).toBeGreaterThan(0);
    expect(before.deliveryLinks).toBeGreaterThan(0);

    // A day past the incident: the shortest window is seven days, so nothing
    // is collectable yet. Each table has its own cutoff, and a cleanup that
    // used one cutoff for all of them would fail here rather than in
    // production, three months later.
    harness().advance(DAY_MS);
    const early = await cleanupAlertingHistory({ now: new Date() });
    expect(Object.values(early).every((count) => count === 0)).toBe(true);
    expect(await rowCounts()).toEqual(before);

    harness().advance(100 * DAY_MS);
    const counts = await cleanupAlertingHistory({ now: new Date() });

    expect(counts.alertEvaluations).toBe(before.evaluations);
    expect(counts.events).toBe(before.events);
    expect(counts.deliveries).toBe(before.deliveries);
    // A delivery is only collectable once nothing links it to an event, and
    // the link is a child of the event. So on its own the delivery statement
    // would find nothing: it is the event delete, earlier in the same
    // transaction, that cascades the link away and releases it.
    expect(await rowCounts()).toMatchObject({
      evaluations: 0,
      events: 0,
      deliveries: 0,
      deliveryLinks: 0,
      groups: 0,
      instances: 0,
    });
  });

  it("keeps an ancient event while its delivery still has attempts left", async () => {
    await insertDirectRule(harness().db, {
      forSecs: 0,
      channelType: "webhook",
    });
    await runOneSettledIncident();
    harness().advance(100 * DAY_MS);

    // A settled incident is collectable on every other count: nothing groups
    // its events any more, and every window has passed. Putting its delivery
    // back into a retriable state is therefore the only thing under test, and
    // the events have to survive on that alone. This is what a delivery whose
    // next attempt is still queued looks like to the cleanup.
    await harness()
      .db.update(alertDeliveries)
      .set({
        status: "failed",
        attempts: ALERT_DELIVERY_MAX_ATTEMPTS - 1,
      });
    await cleanupAlertingHistory({ now: new Date() });
    expect((await rowCounts()).events).toBeGreaterThan(0);

    // One more attempt is the difference between a notification still owed
    // and one that will never be sent. Only then is the event's job done.
    await harness().db.update(alertDeliveries).set({ attempts: ALERT_DELIVERY_MAX_ATTEMPTS });
    await cleanupAlertingHistory({ now: new Date() });
    expect((await rowCounts()).events).toBe(0);
  });

  it("keeps a firing instance however old it is, and takes the inactive one", async () => {
    await insertDirectRule(harness().db, {
      forSecs: 0,
      channelType: "webhook",
    });
    harness().clickhouse.setSignal(BREACHING);
    await harness().fireAndFlush();
    const [instance] = await harness().db.select().from(alertInstances);
    expect(instance.status).toBe("firing");

    // Age is not what separates the two runs below; the row is equally old in
    // both. A firing instance holds the live state the evaluator compares
    // against on every tick. A pass that took it by age would lose the pending
    // clock and the episode, and the next tick would open the incident again
    // as a new one.
    harness().advance(100 * DAY_MS);
    await cleanupAlertingHistory({ now: new Date() });
    expect((await rowCounts()).instances).toBe(1);

    // Only the status changes. `updated_at` keeps its original stamp, so the
    // same cutoff that spared the row a moment ago now takes it.
    await harness().db.update(alertInstances).set({ status: "inactive" });
    await cleanupAlertingHistory({ now: new Date() });
    expect((await rowCounts()).instances).toBe(0);
  });

  it("keeps a group that still holds a member, and the member's event with it", async () => {
    await insertDirectRule(harness().db, {
      forSecs: 0,
      channelType: "webhook",
    });
    harness().clickhouse.setSignal(BREACHING);
    // The fire only, without the flush that follows it: the event joins the
    // group and waits there. A group is idle when nothing is left in it, and
    // this one is holding a notification that has not gone out.
    await harness().runDueJobs();
    expect(await rowCounts()).toMatchObject({ groups: 1, events: 1 });

    harness().advance(100 * DAY_MS);
    await cleanupAlertingHistory({ now: new Date() });

    expect(await rowCounts()).toMatchObject({ groups: 1, events: 1 });
  });

  describe("a fire's membership that nothing will claim again", () => {
    const memberships = () => harness().db.select().from(alertNotificationGroupEvents);

    it("removes the row of a paged fire whose resolve a silence took before it joined the group", async () => {
      await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
      harness().clickhouse.setSignal(BREACHING);
      await harness().fireAndFlush();
      expect(harness().fetchCalls()).toHaveLength(1);
      expect(await memberships()).toHaveLength(1);

      // The group is idle and the resolve is suppressed at process time, so no
      // flush is queued to prune the fire's row.
      await insertSilence(harness().db); // matches service=checkout, resolves too
      harness().clickhouse.setSignal([]);
      harness().advance(60_000);
      await harness().runDueJobs();
      harness().advance(DAY_MS);
      await harness().runDueJobs();
      expect(await memberships()).toHaveLength(1);

      const historyBefore = harness().clickhouse.historyRows().length;
      const counts = await cleanupAlertingHistory({ now: new Date() });

      expect(counts.staleMemberships).toBe(1);
      expect(await memberships()).toEqual([]);
      expect(harness().clickhouse.historyRows()).toHaveLength(historyBefore);
      expect(harness().fetchCalls()).toHaveLength(1);
    });

    it("keeps the row of a fire that has not been flushed, whatever its instance does", async () => {
      await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
      harness().clickhouse.setSignal(BREACHING);
      await harness().runDueJobs(); // the fire joins the group; the flush is not due
      await harness().db.update(alertInstances).set({ status: "inactive" });

      const counts = await cleanupAlertingHistory({ now: new Date() });

      // The flush still owes this fire a terminal.
      expect(counts.staleMemberships).toBe(0);
      expect(await memberships()).toHaveLength(1);
    });

    it("keeps the row of a paged fire whose instance is still firing", async () => {
      await insertDirectRule(harness().db, { forSecs: 0, channelType: "slack" });
      harness().clickhouse.setSignal(BREACHING);
      await harness().fireAndFlush();

      const counts = await cleanupAlertingHistory({ now: new Date() });

      // A later flush pairs its resolve with this row.
      expect(counts.staleMemberships).toBe(0);
      expect(await memberships()).toHaveLength(1);
    });
  });

  it("stops on its time budget, and a later run drains a backlog wider than one batch, reporting every row it took", async () => {
    await insertDirectRule(harness().db, {
      forSecs: 0,
      channelType: "webhook",
    });
    await runOneSettledIncident();
    const before = await rowCounts();
    expect(before.evaluations).toBeGreaterThan(3);

    harness().advance(100 * DAY_MS);
    // The budget is wall clock, deliberately separate from the cutoff clock:
    // a run that overshot it would still be deleting when the next hour's run
    // starts. Spent on arrival, so it stops after one batch with a backlog
    // still there.
    const budgeted = await cleanupAlertingHistory({
      now: new Date(),
      batchSize: 1,
      budgetMs: 0,
      clock: () => 0,
    });
    expect(budgeted.alertEvaluations).toBe(1);
    expect((await rowCounts()).evaluations).toBe(before.evaluations - 1);

    // The loop repeats while any statement filled its batch, which is what
    // lets an hourly run drain a backlog no fixed number of batches could.
    const counts = await cleanupAlertingHistory({
      now: new Date(),
      batchSize: 2,
    });
    expect(counts.alertEvaluations).toBe(before.evaluations - 1);
    expect((await rowCounts()).evaluations).toBe(0);
  });

  it("collects a silence long after its window closed", async () => {
    await insertSilence(harness().db, {
      endsAt: new Date(Date.now() + 60_000),
    });

    harness().advance(30 * DAY_MS);
    await cleanupAlertingHistory({ now: new Date() });
    // A silence outlives its own end by the history window, not by the seven
    // days that govern the evaluation tables: it is part of the record of why
    // a notification did not go out.
    expect((await rowCounts()).silences).toBe(1);

    harness().advance(100 * DAY_MS);
    const counts = await cleanupAlertingHistory({ now: new Date() });
    expect(counts.silences).toBe(1);
    expect((await rowCounts()).silences).toBe(0);
  });
});
