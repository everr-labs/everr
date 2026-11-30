import { describe, expect, it } from "vite-plus/test";
import { deterministicDeliveryEventId, earliestUuidv7Time, uuidv7, uuidv7Time } from "./ids";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("uuidv7", () => {
  it("encodes the creation time recoverably", () => {
    const at = new Date("2026-08-09T12:34:56.789Z");
    const id = uuidv7(at);
    expect(id).toMatch(UUID_RE);
    expect(uuidv7Time(id).toISOString()).toBe(at.toISOString());
  });

  it("stamps version 7 and the RFC variant", () => {
    const id = uuidv7();
    expect(id[14]).toBe("7");
    expect(["8", "9", "a", "b"]).toContain(id[19]);
  });

  it("mints distinct ids for the same millisecond", () => {
    const at = new Date();
    expect(uuidv7(at)).not.toBe(uuidv7(at));
  });
});

describe("earliestUuidv7Time", () => {
  const early = new Date("2026-08-09T12:00:00.000Z");
  const late = new Date("2026-08-10T12:00:00.000Z");

  it("reads the smallest time among the ids", () => {
    expect(earliestUuidv7Time([uuidv7(late), uuidv7(early), uuidv7(late)])).toEqual(early);
  });

  it("has no time to read from no ids", () => {
    expect(earliestUuidv7Time([])).toBeNull();
  });

  it("gives no bound when any id is not a v7", () => {
    const v4 = "5b3c1f0e-8a2d-4c6b-9e1f-0a1b2c3d4e5f";
    const v8 = deterministicDeliveryEventId({
      notificationEventId: uuidv7(),
      dedupKey: "k",
      outcome: "succeeded",
    });
    expect(earliestUuidv7Time([uuidv7(late), v4])).toBeNull();
    expect(earliestUuidv7Time([uuidv7(late), v8])).toBeNull();
    expect(earliestUuidv7Time([uuidv7(late), "not-a-uuid"])).toBeNull();
  });
});

describe("deterministicDeliveryEventId", () => {
  const base = {
    notificationEventId: "0198c0de-0000-7000-8000-000000000001",
    dedupKey: "group-1:slack:ops",
  } as const;

  it("is stable across retries for a success", () => {
    const a = deterministicDeliveryEventId({ ...base, outcome: "succeeded" });
    const b = deterministicDeliveryEventId({ ...base, outcome: "succeeded" });
    expect(a).toBe(b);
    expect(a).toMatch(UUID_RE);
  });

  it("separates outcomes and delivery keys", () => {
    const succeeded = deterministicDeliveryEventId({
      ...base,
      outcome: "succeeded",
    });
    const failed = deterministicDeliveryEventId({
      ...base,
      outcome: "failed",
      attemptAt: new Date("2026-08-09T00:00:00Z"),
    });
    const otherKey = deterministicDeliveryEventId({
      ...base,
      dedupKey: "group-2:slack:ops",
      outcome: "succeeded",
    });
    expect(new Set([succeeded, failed, otherKey]).size).toBe(3);
  });

  it("keeps one row per failed attempt", () => {
    const first = deterministicDeliveryEventId({
      ...base,
      outcome: "failed",
      attemptAt: new Date("2026-08-09T00:00:00Z"),
    });
    const second = deterministicDeliveryEventId({
      ...base,
      outcome: "failed",
      attemptAt: new Date("2026-08-09T00:05:00Z"),
    });
    expect(first).not.toBe(second);
  });
});
