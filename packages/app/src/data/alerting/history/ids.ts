import { createHash, randomBytes } from "node:crypto";

function formatUuid(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// RFC 9562 version 7: 48 bits of unix milliseconds, then random bits with the
// version and variant stamped in. The history surface promises that
// `UUIDv7ToDateTime(event_id)` recovers a row's creation time, so every
// non-delivery id must come from here, never from randomUUID (v4).
export function uuidv7(at: Date = new Date()): string {
  const bytes = randomBytes(16);
  let ms = BigInt(at.getTime());
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuid(bytes);
}

export function uuidv7Time(id: string): Date {
  return new Date(Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16));
}

const UUIDV7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The earliest creation time among `ids`, or null when there is none to read:
 * no ids, or any one that is not a v7 (a v4 or a derived v8 carries no time,
 * and guessing one would put a lower bound where it is wrong).
 */
export function earliestUuidv7Time(ids: readonly string[]): Date | null {
  if (ids.length === 0 || !ids.every((id) => UUIDV7_RE.test(id))) return null;
  return new Date(Math.min(...ids.map((id) => uuidv7Time(id).getTime())));
}

/**
 * A UUID derived from `seed` rather than from time or randomness. Version 8
 * marks it as custom-derived, so a reader cannot mistake it for a v7 whose
 * bytes carry a timestamp. Both deterministic ids below stamp the same way,
 * so a change to the variant bits reaches both.
 */
function deterministicUuidV8(seed: string): string {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuid(bytes);
}

// A chain gets exactly one terminal suppression row, so its id derives from
// the notification event alone. It is deterministic for the same reason as a
// delivery id: the projection runs under Graphile retry, and a retry or a
// racing second writer must converge on one id, not mint a second terminal
// into an append-only table.
export function deterministicSuppressionEventId(notificationEventId: string): string {
  return deterministicUuidV8(`everr.alert_suppression_event.v1\0${notificationEventId}`);
}

// One hold row per silence that holds a chain, so its id derives from the
// pair. Both writers of a hold (the dispatch path and the flush) run under
// Graphile retry, and either can re-defer the same event under the same
// silence: the pair is what makes those converge on one row instead of
// appending a hold per attempt.
export function deterministicHoldEventId(opts: {
  notificationEventId: string;
  silenceId: string;
}): string {
  return deterministicUuidV8(
    `everr.alert_hold_event.v1\0${opts.notificationEventId}\0${opts.silenceId}`,
  );
}

// Delivery outcome rows must not mint random ids: the send job retries, and
// only a deterministic id lets the retry converge instead of appending a
// second row. The id hashes the journal event, the delivery key and the
// outcome; a failed attempt additionally hashes its attempt time, so retries
// keep their own rows while the terminal success id stays stable. Version 8
// marks the id as custom-derived, not time-ordered.
export function deterministicDeliveryEventId(opts: {
  notificationEventId: string;
  dedupKey: string;
  outcome: "succeeded" | "failed";
  attemptAt?: Date;
}): string {
  const attempt = opts.outcome === "failed" ? (opts.attemptAt?.toISOString() ?? "") : "";
  return deterministicUuidV8(
    `everr.alert_delivery_event.v1\0${opts.notificationEventId}\0${opts.dedupKey}\0${opts.outcome}\0${attempt}`,
  );
}
