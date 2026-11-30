import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { enqueueProcessAlertEvent } from "#app/data/alerting/delivery/tasks.ts";
import { eventSubject, matchingSilence } from "#app/data/alerting/silences/matching.ts";
import type { SilenceRow } from "#app/data/alerting/silences/repository.ts";
import { db } from "#app/db/client.ts";
import {
  alertEvents,
  alertInstances,
  alertNotificationGroupEvents,
  alertSilences,
} from "#app/db/schema/index.ts";
import { journalHoldRow, journalTerminalRow, recordAlertHistory } from "../history/clickhouse";
import { instanceKey } from "./grouping";

export function matchSilence(
  event: typeof alertEvents.$inferSelect,
  silences: SilenceRow[],
  now: Date,
) {
  return matchingSilence(eventSubject(event), silences, now);
}

export async function eventStillFiring(event: typeof alertEvents.$inferSelect) {
  if (event.eventType === "instance_resolved") return false;
  const [row] = await db
    .select({ id: alertInstances.id })
    .from(alertInstances)
    .where(
      and(
        eq(alertInstances.organizationId, event.organizationId),
        eq(alertInstances.alertDefinitionId, event.sourceDefinitionId),
        eq(alertInstances.fingerprint, event.instanceFingerprint),
        eq(alertInstances.status, "firing"),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Which of `events` have an instance that is firing right now, as a set of
 * `instanceKey`s. Loaded once per batch rather than one call per member, so a
 * flush weighing hundreds of members does not issue hundreds of single-row
 * lookups.
 *
 * The two `IN` lists are a cross product, so a firing instance that no caller
 * asked about can enter the set. That is harmless: the set is keyed on the
 * pair, so an unasked key never matches a member, and a member matches only
 * when its own definition and fingerprint really are firing.
 */
export async function loadFiringInstanceKeys(
  organizationId: string,
  events: Pick<typeof alertEvents.$inferSelect, "sourceDefinitionId" | "instanceFingerprint">[],
): Promise<Set<string>> {
  if (events.length === 0) return new Set();
  const rows = await db
    .select({
      alertDefinitionId: alertInstances.alertDefinitionId,
      fingerprint: alertInstances.fingerprint,
    })
    .from(alertInstances)
    .where(
      and(
        eq(alertInstances.organizationId, organizationId),
        eq(alertInstances.status, "firing"),
        inArray(alertInstances.alertDefinitionId, [
          ...new Set(events.map((event) => event.sourceDefinitionId)),
        ]),
        inArray(alertInstances.fingerprint, [
          ...new Set(events.map((event) => event.instanceFingerprint)),
        ]),
      ),
    );
  return new Set(
    rows.map((row) =>
      instanceKey({
        sourceDefinitionId: row.alertDefinitionId,
        instanceFingerprint: row.fingerprint,
      }),
    ),
  );
}

/**
 * What a defer did. Only "lifted" asks anything of the caller: the silence
 * ended before the defer could lock it, so the event is not held by it and
 * the remaining silences must be weighed again.
 */
export type DeferOutcome = "held" | "suppressed" | "lost" | "lifted";

export async function deferSuppressedEvent(
  event: typeof alertEvents.$inferSelect,
  silence: SilenceRow,
  now: Date,
  opts: { groupId?: string } = {},
): Promise<DeferOutcome> {
  const shouldRetry = event.eventType !== "instance_resolved" && (await eventStillFiring(event));
  const claimed = await db.transaction(async (tx) => {
    // The silence is read again under a share lock, before anything else. A
    // cancel collapses `ends_at` and enqueues a release for every hold it
    // can see; one that ran before this transaction committed saw none, and
    // a hold written from the copy loaded earlier would wait out the whole
    // original window. Locked first, the cancel's update waits for this
    // commit, and under READ COMMITTED (the default, never overridden here)
    // its release query sees the hold. Cancelled first, the recheck finds the
    // row no longer qualifying and nothing is written.
    //
    // It asks only whether the silence was canceled or has ended. Whether it
    // has started was the caller's match, on the app clock. Asking again on
    // the database clock would lift a silence that just started whenever the
    // worker runs ahead, and page everything it covers. `expireSilence` is
    // the only writer of `canceled_at` and stamps every cancel, started or
    // not.
    //
    // `clock_timestamp()`, not `now()`: the latter is the start of this
    // transaction, and the wait on the cancel's row lock is exactly what it
    // would not account for.
    const [locked] = await tx
      .select()
      .from(alertSilences)
      .where(
        and(
          eq(alertSilences.id, silence.id),
          eq(alertSilences.organizationId, event.organizationId),
          isNull(alertSilences.canceledAt),
          sql`${alertSilences.endsAt} > clock_timestamp()`,
        ),
      )
      .for("share");
    if (!locked) return "lifted";
    // The flush's own membership goes in the same transaction as the retry.
    // As a later statement, a release landing between the two re-dispatches
    // the event, whose insert collides with this row and does nothing, and the
    // delete then leaves a processed event in no group.
    //
    // A membership already gone means the flush no longer owns the chain: a
    // rule delete cascaded the group and gave this unflushed member its own
    // terminal, without touching the stamp this flush read. Deferring anyway
    // would add a second terminal row.
    if (opts.groupId) {
      const removed = await tx
        .delete(alertNotificationGroupEvents)
        .where(
          and(
            eq(alertNotificationGroupEvents.groupId, opts.groupId),
            eq(alertNotificationGroupEvents.eventId, event.id),
          ),
        )
        .returning({ eventId: alertNotificationGroupEvents.eventId });
      if (removed.length === 0) return "lost";
    }
    const stamped = await tx
      .update(alertEvents)
      .set({
        silenceId: silence.id,
        processedAt: shouldRetry ? null : now,
      })
      // This write is a claim, like the dispatch stamp. A concurrent pause or
      // delete cancels through `processed_at IS NULL` and projects the
      // chain's terminal. An unguarded defer would overwrite that stamp, and
      // then revive the canceled event or write a second terminal.
      //
      // Matching the value this processor read keeps exactly one owner: the
      // process path read NULL, the flush path read its own dispatch stamp,
      // and a cancel's stamp matches neither.
      .where(
        and(
          eq(alertEvents.id, event.id),
          event.processedAt === null
            ? isNull(alertEvents.processedAt)
            : eq(alertEvents.processedAt, event.processedAt),
        ),
      )
      .returning({ id: alertEvents.id });
    if (stamped.length === 0) return "lost";
    if (shouldRetry) {
      const runAt = locked.endsAt;
      await enqueueProcessAlertEvent(tx, event.id, {
        keySuffix: runAt.toISOString(),
        runAt,
      });
    }
    return "claimed";
  });
  // The cancel that won the claim owns the terminal; recording one here too
  // would put two suppression rows on one chain.
  if (claimed === "lifted" || claimed === "lost") return claimed;
  // A hold is a fact; a withholding is not one yet. The event is reconsidered
  // when the silence lapses and may still go out. So the row says "held by
  // this silence", and the chain ends later with a delivery or a suppression.
  // The id derives from the event and the silence, so both defer paths and
  // their retries converge on one row per hold.
  if (shouldRetry) {
    await recordAlertHistory(event.sourceDefinitionId, [journalHoldRow(event, silence)], {
      convergesOnRetry: true,
    });
    return "held";
  }
  await recordAlertHistory(event.sourceDefinitionId, [journalTerminalRow(event, { silence })], {
    convergesOnRetry: true,
  });
  return "suppressed";
}
