import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { CHANNEL_TEXT_MIN } from "#app/data/alerting/delivery/channel-text-limits.ts";
import { ALERT_DELIVERY_MAX_ATTEMPTS } from "#app/data/alerting/delivery/config.ts";
import type { ChannelNotification } from "#app/data/alerting/delivery/providers/message.ts";
import {
  ALERT_SEND_DELIVERY_TASK,
  AlertGroupTaskPayloadSchema,
  enqueueFlushGroup,
  IDLE_GROUP_FLUSH_AT,
} from "#app/data/alerting/delivery/tasks.ts";
import { loadActiveSilences } from "#app/data/alerting/silences/repository.ts";
import { currentTraceLink } from "#app/data/alerting/trace-link.ts";
import { db } from "#app/db/client.ts";
import {
  alertChannels,
  alertDefaultChannels,
  alertDefinitions,
  alertDeliveries,
  alertDeliveryEvents,
  alertEvents,
  alertNotificationGroupEvents,
  alertNotificationGroups,
} from "#app/db/schema/index.ts";
import { truncateWithEllipsis } from "#app/lib/truncate.ts";
import { addWorkerJobInTransaction } from "#app/server/worker/jobs.ts";
import { journalTerminalRow, recordAlertHistory } from "../history/clickhouse";
import { setAlertSpanAttributes } from "../telemetry";
import {
  type GroupMember,
  groupNotificationPlan,
  instanceKey,
  memberVerdict,
  nextGroupFlushState,
} from "./grouping";
import { deliverableGroupMemberQuery, unannouncedFireEpisodes } from "./journal-reader";
import { deferSuppressedEvent, loadFiringInstanceKeys, matchSilence } from "./suppression";
import { alertDeliveryHash } from "./targeting";

// The body budgets against the tightest channel limit, keeping a margin for
// the title and url framing; the sender cuts the body further when a long
// url eats past the margin, never the url itself. No production path sets a
// url yet, so the margin is currently spent on the title alone. The title carries the full
// firing/resolved counts, so cutting lines never hides how big the group is.
const COMPOSE_FRAME_MARGIN = 200;
const BODY_MAX_CHARS = CHANNEL_TEXT_MIN - COMPOSE_FRAME_MARGIN;
export const BODY_MAX_EVENTS = 20;
const LINE_MAX_CHARS = 200;
// Room kept back for the "…and N more" line so appending it cannot overflow.
const OMITTED_LINE_RESERVE = 48;

// Bounds one flush's claimed membership set. Past this, a storm feeding one
// group would push one worker through an unbounded number of suppression
// checks. What is left stays linked and unflushed, and the pending count this
// flush already computes turns it into a follow-up flush, not a lost member.
export const FLUSH_GROUP_MEMBER_CLAIM_CAP = 500;

export type NotificationEvent = Pick<
  typeof alertEvents.$inferSelect,
  "eventType" | "slug" | "instanceLabels" | "notificationTitle" | "notificationDescription"
>;

export function formatNotification(events: NotificationEvent[]): ChannelNotification {
  const firing = events.filter((event) => event.eventType !== "instance_resolved").length;
  const resolved = events.length - firing;
  const title = [firing > 0 ? `${firing} firing` : "", resolved > 0 ? `${resolved} resolved` : ""]
    .filter(Boolean)
    .join(", ");
  const lines: string[] = [];
  let used = 0;
  for (const event of events) {
    if (lines.length >= BODY_MAX_EVENTS) break;
    const labels = Object.entries(event.instanceLabels)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join(", ");
    const heading = event.notificationTitle || event.slug;
    const detail = event.notificationDescription ? `: ${event.notificationDescription}` : "";
    const full = `${event.eventType === "instance_resolved" ? "Resolved" : "Firing"}: ${heading}${labels ? ` (${labels})` : ""}${detail}`;
    const line = truncateWithEllipsis(full, LINE_MAX_CHARS);
    const cost = line.length + (lines.length > 0 ? 1 : 0);
    if (used + cost > BODY_MAX_CHARS - OMITTED_LINE_RESERVE) break;
    lines.push(line);
    used += cost;
  }
  const omitted = events.length - lines.length;
  if (omitted > 0) {
    lines.push(`…and ${omitted} more events in this group`);
  }
  return {
    title: `Everr alert: ${title}`,
    body: lines.join("\n"),
    status: firing > 0 ? "firing" : "resolved",
  };
}

async function directRuleChannels(
  organizationId: string,
  alertDefinitionId: string,
): Promise<{ channel: typeof alertChannels.$inferSelect }[]> {
  const [definition] = await db
    .select({ spec: alertDefinitions.spec })
    .from(alertDefinitions)
    .where(
      and(
        eq(alertDefinitions.organizationId, organizationId),
        eq(alertDefinitions.id, alertDefinitionId),
      ),
    )
    .limit(1);
  const names = definition?.spec.notifications?.channels ?? [];
  if (names.length === 0) return [];
  return db
    .select({ channel: alertChannels })
    .from(alertChannels)
    .where(
      and(eq(alertChannels.organizationId, organizationId), inArray(alertChannels.name, names)),
    )
    .orderBy(asc(alertChannels.name));
}

export async function flushAlertGroup(
  rawPayload: unknown,
  { claimCap = FLUSH_GROUP_MEMBER_CLAIM_CAP }: { claimCap?: number } = {},
): Promise<void> {
  const { groupId } = AlertGroupTaskPayloadSchema.parse(rawPayload);
  // Claim under the same lock processAlertEvent takes. Without it, a delete
  // built from a stale snapshot destroys a membership inserted between this
  // read and that delete, and its event is never delivered.
  const claimed = await db.transaction(async (tx) => {
    const [group] = await tx
      .select()
      .from(alertNotificationGroups)
      .where(eq(alertNotificationGroups.id, groupId))
      .for("update")
      .limit(1);
    if (!group || group.nextFlushAt > new Date()) return null;
    setAlertSpanAttributes({ tenant: group.organizationId });
    const rows = await deliverableGroupMemberQuery(tx, group.id, claimCap);
    if (rows.length === 0) {
      // Nothing claimed. Park on the idle sentinel rather than leave
      // nextFlushAt in the past, or the next event dispatched here skips its
      // group wait and pages alone.
      await tx
        .update(alertNotificationGroups)
        .set({ nextFlushAt: IDLE_GROUP_FLUSH_AT, updatedAt: new Date() })
        .where(eq(alertNotificationGroups.id, group.id));
      return null;
    }
    return { group, rows };
  });
  if (!claimed) return;
  const { group, rows } = claimed;
  // A capped claim means the group is larger than one flush can carry, so the
  // rest waits for the next one. That split is invisible in the delivery
  // itself, and it is the reason a big group's tail pages late.
  setAlertSpanAttributes({
    batchSize: rows.length,
    batchCapped: rows.length >= claimCap,
  });
  // Only these memberships are this flush's to remove. Anything added while
  // suppression is evaluated below belongs to the next flush.
  const claimedEventIds = new Set(rows.map(({ event }) => event.id));
  // A member whose rule was paused or deleted, or whose instance has stopped
  // firing, must not notify. Its membership stays in the claimed set, so the
  // committing delete below removes it; a member that never made a
  // notification also gets its terminal suppression row so its chain does not
  // dangle. See `memberVerdict` for why live instance state, not the
  // membership row, is what decides.
  const droppedRows: {
    row: (typeof rows)[number];
    reason: NonNullable<ReturnType<typeof memberVerdict>["terminal"]>;
  }[] = [];
  const candidateRows: typeof rows = [];
  const keptRows: typeof rows = [];
  const firingKeys = await loadFiringInstanceKeys(
    group.organizationId,
    rows.filter(({ event }) => event.eventType !== "instance_resolved").map(({ event }) => event),
  );
  const resolvedKeys = new Set(
    rows
      .filter(({ event }) => event.eventType === "instance_resolved")
      .map(({ event }) => instanceKey(event)),
  );
  for (const row of rows) {
    const key = instanceKey(row.event);
    const verdict = memberVerdict({
      ruleActive: row.ruleActive,
      eventType: row.event.eventType,
      flushedAt: row.flushedAt,
      instanceFiring: firingKeys.has(key),
      resolveInBatch: resolvedKeys.has(key),
    });
    if (verdict.deliverable) {
      candidateRows.push(row);
      continue;
    }
    if (verdict.terminal) droppedRows.push({ row, reason: verdict.terminal });
  }
  // Loaded once for the whole flush, not once per member: matchingSilence
  // ran an org-wide scan, so a flush with hundreds of members used to issue
  // hundreds of identical scans.
  const now = new Date();
  const silences =
    candidateRows.length > 0 ? await loadActiveSilences(group.organizationId, now) : [];
  for (const row of candidateRows) {
    const { event, flushedAt } = row;
    let silence = matchSilence(event, silences, now);
    // Already announced: deferring would write a terminal (or a second page
    // later) for an alert someone was paged about, so it owes none and stays
    // out of this notification. Its row stays only while the instance still
    // fires with no resolve in this batch: the row is what a later flush
    // pairs the resolve with. Otherwise nothing will ever claim it again, and
    // a row left behind blocks retention and idle-group cleanup.
    if (silence && flushedAt !== null) {
      const key = instanceKey(event);
      if (
        event.eventType !== "instance_resolved" &&
        firingKeys.has(key) &&
        !resolvedKeys.has(key)
      ) {
        claimedEventIds.delete(event.id);
      }
      continue;
    }
    // A silence the defer finds already lifted drops out of the list and the
    // member is weighed against the rest, so each pass shrinks it and the
    // loop ends.
    while (
      silence &&
      (await deferSuppressedEvent(event, silence, now, { groupId: group.id })) === "lifted"
    ) {
      silences.splice(silences.indexOf(silence), 1);
      silence = matchSilence(event, silences, now);
    }
    if (silence) {
      // Disown the id: deferral reschedules processing, which re-adds the
      // membership, and this loop can outlast that. Still owning the id would
      // make the commit below delete that fresh row.
      claimedEventIds.delete(event.id);
      continue;
    }
    if (event.silenceId) {
      await db.update(alertEvents).set({ silenceId: null }).where(eq(alertEvents.id, event.id));
    }
    keptRows.push(row);
  }
  // A fire is let through for its resolve in the batch. When a silence took
  // that resolve, nothing supersedes the fire any more, and a lone unflushed
  // fire would page "Firing" for an instance that is no longer firing. So it
  // is judged again without the resolve. Its row stays claimed either way.
  const keptResolveKeys = new Set(
    keptRows
      .filter(({ event }) => event.eventType === "instance_resolved")
      .map(({ event }) => instanceKey(event)),
  );
  const members: GroupMember<(typeof rows)[number]["event"]>[] = [];
  for (const row of keptRows) {
    const key = instanceKey(row.event);
    if (
      row.event.eventType !== "instance_resolved" &&
      resolvedKeys.has(key) &&
      !keptResolveKeys.has(key)
    ) {
      const verdict = memberVerdict({
        ruleActive: row.ruleActive,
        eventType: row.event.eventType,
        flushedAt: row.flushedAt,
        instanceFiring: firingKeys.has(key),
        resolveInBatch: false,
      });
      if (!verdict.deliverable) {
        if (verdict.terminal) droppedRows.push({ row, reason: verdict.terminal });
        continue;
      }
    }
    members.push({ event: row.event, flushedAt: row.flushedAt });
  }
  const claimedResolves = rows.flatMap(({ event }) =>
    event.eventType === "instance_resolved" && event.episodeId ? [event] : [],
  );
  const {
    active,
    notify: notificationEvents,
    droppedUnannounced,
  } = groupNotificationPlan(
    members,
    await unannouncedFireEpisodes(
      group.organizationId,
      claimedResolves.map((event) => event.sourceDefinitionId),
      claimedResolves.flatMap((event) => (event.episodeId ? [event.episodeId] : [])),
    ),
  );
  // A direct group's channels resolve by name at flush time: the rule's spec
  // is the truth for what it declared, and only the names that exist as
  // channels right now deliver. A name with no channel simply drops out, the
  // same as if the spec had never mentioned it.
  const channels = group.directAlertDefinitionId
    ? await directRuleChannels(group.organizationId, group.directAlertDefinitionId)
    : group.defaultTier
      ? await db
          .select({ channel: alertChannels })
          .from(alertDefaultChannels)
          .innerJoin(
            alertChannels,
            and(
              eq(alertDefaultChannels.organizationId, alertChannels.organizationId),
              eq(alertDefaultChannels.channelId, alertChannels.id),
            ),
          )
          .where(
            and(
              eq(alertDefaultChannels.organizationId, group.organizationId),
              eq(alertDefaultChannels.tier, group.defaultTier),
            ),
          )
          .orderBy(asc(alertChannels.name))
      : [];
  // A notification-worthy set with nowhere to send it: the flush below still
  // takes these members out of the group, so without a terminal here their
  // chains would read as delivered with no record of why nothing went out.
  // Guarded on repo-level channel requirements today, but the invariant
  // ("chains end in an outcome") must hold regardless.
  const flushedBefore = new Set(
    members.filter((member) => member.flushedAt !== null).map(({ event }) => event.id),
  );
  const noChannelDrops =
    channels.length === 0 && notificationEvents.length > 0
      ? notificationEvents.filter((event) => !flushedBefore.has(event.id))
      : [];
  const notification = formatNotification(notificationEvents);
  const committed = await db.transaction(async (tx) => {
    // Re-read under lock: another writer may have moved nextFlushAt while this
    // flush was evaluating suppression, and that schedule must not be lost.
    const [fresh] = await tx
      .select()
      .from(alertNotificationGroups)
      .where(eq(alertNotificationGroups.id, group.id))
      .for("update")
      .limit(1);
    if (!fresh) return false;
    let created = 0;
    const dedupEventIds = notificationEvents.map((event) => event.id).sort();
    for (const { channel } of notificationEvents.length > 0 ? channels : []) {
      const dedupKey = alertDeliveryHash(
        group.id,
        channel.id,
        group.nextFlushAt.toISOString(),
        ...dedupEventIds,
      );
      const inserted = await tx
        .insert(alertDeliveries)
        .values({
          dedupKey,
          organizationId: group.organizationId,
          notificationGroupId: group.id,
          channelId: channel.id,
          channelName: channel.name,
          notification,
        })
        .onConflictDoNothing()
        .returning({ dedupKey: alertDeliveries.dedupKey });
      if (inserted.length === 0) continue;
      created += 1;
      await tx.insert(alertDeliveryEvents).values(
        notificationEvents.map((event) => ({
          organizationId: group.organizationId,
          deliveryDedupKey: dedupKey,
          eventId: event.id,
        })),
      );
      await addWorkerJobInTransaction(
        tx,
        ALERT_SEND_DELIVERY_TASK,
        { dedupKey, ...currentTraceLink() },
        {
          jobKey: `${ALERT_SEND_DELIVERY_TASK}:${dedupKey}`,
          jobKeyMode: "replace",
          maxAttempts: ALERT_DELIVERY_MAX_ATTEMPTS,
        },
      );
    }
    const flushedAt = new Date();
    if (claimedEventIds.size > 0) {
      await tx
        .delete(alertNotificationGroupEvents)
        .where(
          and(
            eq(alertNotificationGroupEvents.groupId, group.id),
            inArray(alertNotificationGroupEvents.eventId, [...claimedEventIds]),
          ),
        );
    }
    // `active` is a subset of what was notified, so every row reinserted here
    // has been through this flush. A fire dropped for lack of a channel was
    // marked flushed but never paged, so it does not stay: kept as flushed,
    // its resolve would read as following a page and announce a recovery
    // nobody heard about.
    const noChannelDropIds = new Set(noChannelDrops.map((event) => event.id));
    const remaining = active.filter((event) => !noChannelDropIds.has(event.id));
    if (remaining.length > 0) {
      await tx.insert(alertNotificationGroupEvents).values(
        remaining.map((event) => ({
          organizationId: group.organizationId,
          groupId: group.id,
          eventId: event.id,
          flushedAt,
        })),
      );
    }
    const [pending] = await tx
      .select({ unflushed: count() })
      .from(alertNotificationGroupEvents)
      .where(
        and(
          eq(alertNotificationGroupEvents.groupId, group.id),
          isNull(alertNotificationGroupEvents.flushedAt),
        ),
      );
    const { nextFlushAt, enqueue } = nextGroupFlushState({
      pendingFlushAt: fresh.nextFlushAt,
      hasUnflushedMembers: (pending?.unflushed ?? 0) > 0,
      now: flushedAt,
    });
    await tx
      .update(alertNotificationGroups)
      .set({
        nextFlushAt,
        lastFlushedAt: flushedAt,
        updatedAt: flushedAt,
      })
      .where(eq(alertNotificationGroups.id, group.id));
    if (enqueue) {
      await enqueueFlushGroup(tx, group.id, nextFlushAt);
    }
    // Set inside the transaction, so a rollback leaves no span claiming
    // deliveries that were never committed.
    setAlertSpanAttributes({ deliveries: created });
    return true;
  });
  // A group gone by commit time was cascaded by its rule's delete, which
  // already gave every unflushed member its terminal. The history table keeps
  // every row it is given, so writing these too would put a second outcome on
  // those chains.
  if (!committed) return;
  if (droppedRows.length > 0 || droppedUnannounced.length > 0 || noChannelDrops.length > 0) {
    await recordAlertHistory(
      null,
      [
        ...droppedRows.map(({ row: { event }, reason }) => journalTerminalRow(event, { reason })),
        // A resolve whose fire never went out. Nobody was told this instance
        // was firing, so the resolve does not notify either. Its chain still
        // needs a terminal, or it reads as forever in flight.
        ...droppedUnannounced.map((event) => journalTerminalRow(event)),
        // A rule or tier with no channels attached: nothing was sent, and
        // these are not kept as announced.
        ...noChannelDrops.map((event) => journalTerminalRow(event, { reason: "no_channels" })),
      ],
      { convergesOnRetry: true },
    );
  }
}
