import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { setRouteResolver } from "../state/route.js";
import { createSessionContext } from "../state/session.js";
import { pageAttrs } from "./envelope.js";
import { stubTransportFetch } from "../test-fetch.js";
import type { OtlpSpan } from "../test-kit.js";
import {
  type AttrValue,
  type BeforeSend,
  createEmitter,
  type Emit,
  type EmitSpan,
  type SendEvent,
} from "./emitter.js";
import { fetchSend, type Send } from "./transport.js";

type SentBatch = {
  url: string;
  headers: Record<string, string>;
  keepalive: boolean | undefined;
  bodyLength: number;
  payload: {
    resourceLogs: Array<{
      resource: { attributes: Array<{ key: string; value: object }> };
      scopeLogs: Array<{
        scope: { name: string; version: string };
        logRecords: Array<{
          timeUnixNano: string;
          severityNumber: number;
          eventName: string;
          body: object;
          attributes: Array<{ key: string; value: object }>;
        }>;
      }>;
    }>;
  };
};

let sent: SentBatch[];
let emit: Emit;
let flush: () => Promise<void>;
let exitFlush: () => void;
let emitSpan: EmitSpan;

function makeEmitter(
  envelope: (session?: string) => Record<string, AttrValue | null | undefined> = () => ({}),
  beforeSend?: BeforeSend,
  observe?: (item: SendEvent) => void,
) {
  sent = [];
  stubTransportFetch(
    vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new TypeError("Expected a text request body");
      sent.push({
        url: url instanceof Request ? url.url : url?.toString(),
        headers: (init?.headers ?? {}) as Record<string, string>,
        keepalive: init?.keepalive,
        bodyLength: init?.body.length,
        payload: JSON.parse(init?.body),
      });
      return Promise.resolve(new Response(null, { status: 200 }));
    }),
  );
  return createEmitter(
    fetchSend("https://ingest.example/v1/logs", "https://ingest.example/v1/traces", {
      Authorization: "Bearer key",
    }),
    true,
    { "service.name": "svc", "everr.screen.width": 1920 },
    { name: "@everr/otel-web", version: "test" },
    envelope,
    beforeSend,
    undefined,
    observe,
  );
}

function sentRecords() {
  return sent.flatMap((b) => b.payload.resourceLogs[0].scopeLogs[0].logRecords);
}

beforeEach(() => {
  vi.useFakeTimers();
  [emit, flush, exitFlush, emitSpan] = makeEmitter();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("createEmitter", () => {
  it("batches on the scheduled delay rather than per event", async () => {
    emit("everr.browser.page_view");
    emit("everr.browser.page_view");
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toHaveLength(1);
    expect(sentRecords()).toHaveLength(2);
  });

  it("flushes immediately when the batch size is reached", () => {
    for (let i = 0; i < 32; i++) emit("everr.browser.page_view");
    expect(sent).toHaveLength(1);
    expect(sentRecords()).toHaveLength(32);
  });

  it("flush() sends whatever is pending and clears the timer", async () => {
    emit("everr.browser.page_view");
    await flush();
    expect(sentRecords()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(1);
  });

  it("posts OTLP JSON with resource, scope, headers, and typed attributes", async () => {
    [emit, flush, exitFlush] = makeEmitter(() => ({ "session.id": "s1" }));
    emit("everr.browser.page_view", { "everr.navigation.type": "initial" });
    await flush();

    const batch = sent[0];
    expect(batch.url).toBe("https://ingest.example/v1/logs");
    expect(batch.headers).toMatchObject({
      "Content-Type": "application/json",
      Authorization: "Bearer key",
    });
    const resourceLog = batch.payload.resourceLogs[0];
    expect(resourceLog.resource.attributes).toContainEqual({
      key: "service.name",
      value: { stringValue: "svc" },
    });
    expect(resourceLog.resource.attributes).toContainEqual({
      key: "everr.screen.width",
      value: { intValue: "1920" },
    });
    const record = resourceLog.scopeLogs[0].logRecords[0];
    expect(record.eventName).toBe("everr.browser.page_view");
    expect(record.severityNumber).toBe(9);
    expect(record.timeUnixNano).toMatch(/^\d+$/);
    expect(record.attributes).toContainEqual({
      key: "session.id",
      value: { stringValue: "s1" },
    });
    expect(record.attributes).toContainEqual({
      key: "everr.navigation.type",
      value: { stringValue: "initial" },
    });
  });

  it("stamps the envelope at emit time, not flush time", async () => {
    let sessionId = "before";
    [emit, flush, exitFlush] = makeEmitter(() => ({ "session.id": sessionId }));
    emit("everr.browser.page_view");
    sessionId = "after";
    await flush();
    expect(sentRecords()[0].attributes).toContainEqual({
      key: "session.id",
      value: { stringValue: "before" },
    });
  });

  it("defaults the timestamp to the instant emit is called", async () => {
    vi.setSystemTime(new Date("2024-08-30T00:00:00.123Z"));
    [emit, flush, exitFlush] = makeEmitter(
      () => ({}),
      (item) => {
        vi.setSystemTime(new Date("2024-08-30T00:00:05.123Z"));
        return item;
      },
    );
    emit("everr.browser.page_view");
    await flush();
    expect(sentRecords()[0].timeUnixNano).toBe("1724976000123000000");
  });

  it("sends each log batch in timestamp order, stable for equal times", async () => {
    emit("later", {}, 10);
    emit("earlier-a", {}, 2);
    emit("earlier-b", {}, 2);
    await flush();
    expect(sentRecords().map((record) => record.eventName)).toEqual([
      "earlier-a",
      "earlier-b",
      "later",
    ]);
  });

  it("never drops a record on the normal flush path, whatever the burst size", async () => {
    // The queue has no limit until the sampling exists. Thus a large number of
    // records, much more than the batch size, must all go to the server. The
    // automatic flushes at the batch size and the last manual flush send them.
    for (let i = 0; i < 250; i++) emit("everr.browser.page_view");
    await flush();
    expect(sentRecords()).toHaveLength(250);
  });

  it("exitFlush posts with keepalive and empties the queue", () => {
    emit("everr.browser.page_view");
    exitFlush();
    expect(sent).toHaveLength(1);
    expect(sent[0].keepalive).toBe(true);
    exitFlush();
    expect(sent).toHaveLength(1);
  });

  it("truncates the exit payload to the keepalive budget, oldest records first", () => {
    const filler = "x".repeat(3000);
    // The sequence of a true exit: the interactions of the page, then the
    // records that the hide handlers make immediately before the truncation.
    // The total stays below the batch size, and thus no usual flush operates
    // and all the records are on the exit path.
    for (let i = 0; i < 29; i++) emit("everr.browser.interaction.click", { filler });
    emit("browser.web_vital", { filler });
    emit("everr.browser.page_leave", { filler });
    exitFlush();

    const names = sentRecords().map((r) => r.eventName);
    expect(sent).toHaveLength(1);
    expect(sent[0].bodyLength).toBeLessThanOrEqual(64_000);
    expect(names.length).toBeLessThan(31);
    // The records of the exit are the most recent records, and thus they stay.
    // The code removes the interactions at the front of the queue, which had
    // the full delay of the batch to go out on a usual flush.
    expect(names.at(-1)).toBe("everr.browser.page_leave");
    expect(names.at(-2)).toBe("browser.web_vital");
  });

  it("swallows transport failures", async () => {
    stubTransportFetch(vi.fn(() => Promise.reject(new Error("network down"))));
    const [failingEmit, failingFlush] = createEmitter(
      fetchSend("https://ingest.example/v1/logs", "https://ingest.example/v1/traces", undefined),
      true,
      {},
      { name: "s", version: "v" },
      () => ({}),
    );
    failingEmit("everr.browser.page_view");
    await expect(failingFlush()).resolves.toBeUndefined();
  });
});

/** The spans on the wire of the first sent batch. */
const wireSpans = () =>
  (
    sent[0].payload as unknown as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: OtlpSpan[] }> }>;
    }
  ).resourceSpans[0].scopeSpans[0].spans;

describe("span pipeline", () => {
  it("ships spans as OTLP resourceSpans to the sibling /v1/traces path", async () => {
    [emit, flush, exitFlush, emitSpan] = makeEmitter(() => ({
      "session.id": "s1",
    }));
    emitSpan("a".repeat(32), "b".repeat(16), "GET /api", 1_000, 1_400, {
      "http.request.method": "GET",
    });
    await flush();

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://ingest.example/v1/traces");
    const payload = sent[0].payload as unknown as {
      resourceSpans: Array<{
        resource: { attributes: Array<{ key: string }> };
        scopeSpans: Array<{
          spans: Array<Record<string, unknown>>;
        }>;
      }>;
    };
    const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.name).toBe("GET /api");
    expect(span.kind).toBe(1);
    expect(span.startTimeUnixNano).toBe("1000000000");
    expect(span.endTimeUnixNano).toBe("1400000000");
    expect(span.status).toBeUndefined();
    // The span attributes carry the envelope, the same as the log records.
    const keys = (span.attributes as Array<{ key: string }>).map((a) => a.key);
    expect(keys).toContain("session.id");
    expect(keys).toContain("http.request.method");
  });

  it("ships the parent span id of a child, and none for a root", async () => {
    emitSpan("a".repeat(32), "b".repeat(16), "PageLoad", 1, 2, {});
    emitSpan("a".repeat(32), "c".repeat(16), "work", 1, 2, {}, undefined, "b".repeat(16));
    await flush();
    const [root, child] = wireSpans();
    expect(root.parentSpanId).toBeUndefined();
    expect(child.parentSpanId).toBe("b".repeat(16));
  });

  it("sends each trace batch in start-time order, stable for equal times", async () => {
    emitSpan("a".repeat(32), "b".repeat(16), "later", 10, 11, {});
    emitSpan("a".repeat(32), "c".repeat(16), "earlier-a", 2, 3, {});
    emitSpan("a".repeat(32), "d".repeat(16), "earlier-b", 2, 4, {});
    await flush();
    expect(wireSpans().map((span) => span.name)).toEqual(["earlier-a", "earlier-b", "later"]);
  });

  it("marks error spans with OTLP status ERROR and keeps the message", async () => {
    emitSpan("a".repeat(32), "b".repeat(16), "GET /api", 1, 2, {}, { code: 2, message: "missing" });
    await flush();
    const payload = sent[0].payload as unknown as {
      resourceSpans: Array<{
        scopeSpans: Array<{
          spans: Array<{ status: { code?: number; message?: string } }>;
        }>;
      }>;
    };
    expect(payload.resourceSpans[0].scopeSpans[0].spans[0].status).toEqual({
      code: 2,
      message: "missing",
    });
  });

  it("ships OK, links, and array attributes", async () => {
    emitSpan(
      "a".repeat(32),
      "b".repeat(16),
      "work",
      1,
      2,
      { "everr.tags": ["a", "b"], "everr.mixed": ["a", 1] as never },
      { code: 1 },
      undefined,
      1,
      [
        {
          traceId: "c".repeat(32),
          spanId: "d".repeat(16),
          traceFlags: 1,
          attributes: { "everr.link": "cause" },
        },
      ],
    );
    await flush();
    const span = wireSpans()[0] as unknown as {
      status?: { code: number; message?: string };
      links: Array<{
        traceId: string;
        spanId: string;
        flags: number;
        attributes: Array<{ key: string; value: { stringValue: string } }>;
      }>;
      attributes: Array<{ key: string; value: Record<string, unknown> }>;
    };
    expect(span.status).toEqual({ code: 1 });
    expect(span.links).toEqual([
      {
        traceId: "c".repeat(32),
        spanId: "d".repeat(16),
        flags: 1,
        attributes: [{ key: "everr.link", value: { stringValue: "cause" } }],
      },
    ]);
    expect(span.attributes.find((a) => a.key === "everr.tags")?.value).toEqual({
      arrayValue: { values: [{ stringValue: "a" }, { stringValue: "b" }] },
    });
    expect(span.attributes.find((a) => a.key === "everr.mixed")?.value).toEqual({
      arrayValue: { values: [{ stringValue: "a" }, { intValue: "1" }] },
    });
  });

  it("beforeSend can change the name and the attributes of a span", async () => {
    [emit, flush, exitFlush, emitSpan] = makeEmitter(
      () => ({ "url.full": "https://app.example/reset?token=s3cret" }),
      (item) => ({
        ...item,
        ...(item.kind === "span" ? { name: "redacted" } : {}),
        attributes: {
          ...item.attributes,
          "url.full": String(item.attributes["url.full"]).split("?")[0],
        },
      }),
    );
    emitSpan("a".repeat(32), "b".repeat(16), "GET /api", 1, 2, {
      "http.request.method": "GET",
    });
    await flush();

    const span = (
      sent[0].payload as unknown as {
        resourceSpans: Array<{
          scopeSpans: Array<{
            spans: Array<{
              name: string;
              attributes: Array<{
                key: string;
                value: { stringValue: string };
              }>;
            }>;
          }>;
        }>;
      }
    ).resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.name).toBe("redacted");
    // The hook sees the envelope, and thus it can reach url.full.
    expect(span.attributes.find((a) => a.key === "url.full")?.value.stringValue).toBe(
      "https://app.example/reset",
    );
    expect(span.attributes.map((a) => a.key)).toContain("http.request.method");
  });

  it("beforeSend drops the span when it returns null", async () => {
    [emit, flush, exitFlush, emitSpan] = makeEmitter(
      () => ({}),
      (item) => (item.kind === "span" ? null : item),
    );
    emitSpan("a".repeat(32), "b".repeat(16), "GET /api", 1, 2, {});
    emit("everr.browser.page_view");
    await flush();

    // The traces post is absent, and the log record still goes out. Thus the
    // hook can select one signal.
    expect(sent.map((b) => b.url)).toEqual(["https://ingest.example/v1/logs"]);
  });

  it("flushes logs and spans as two posts on one timer", async () => {
    emit("everr.browser.page_view");
    emitSpan("a".repeat(32), "b".repeat(16), "GET /api", 1, 2, {});
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent.map((b) => b.url).sort()).toEqual([
      "https://ingest.example/v1/logs",
      "https://ingest.example/v1/traces",
    ]);
  });
});

describe("beforeSend on the log path", () => {
  it("changes the body, the attributes, the event name and the severity", async () => {
    [emit, flush, exitFlush, emitSpan] = makeEmitter(
      () => ({ "url.full": "https://app.example/reset?token=s3cret" }),
      (item) => {
        if (item.kind !== "log") return item;
        return {
          ...item,
          eventName: "everr.browser.page_view",
          severityNumber: 13,
          body: item.body.replace(/tok_\w+/g, "[redacted]"),
          attributes: {
            ...item.attributes,
            "url.full": String(item.attributes["url.full"]).split("?")[0],
          },
        };
      },
    );
    emit("exception", { "exception.type": "Error" }, undefined, 17, "Error: tok_abc");
    await flush();

    const record = sentRecords()[0];
    expect(record.eventName).toBe("everr.browser.page_view");
    expect(record.severityNumber).toBe(13);
    expect(record.body).toEqual({ stringValue: "Error: [redacted]" });
    expect(record.attributes).toContainEqual({
      key: "url.full",
      value: { stringValue: "https://app.example/reset" },
    });
    expect(record.attributes.map((a) => a.key)).toContain("exception.type");
  });

  it("drops the record when it returns null", async () => {
    [emit, flush, exitFlush, emitSpan] = makeEmitter(
      () => ({}),
      (item) => (item.kind === "log" && item.eventName === "exception" ? null : item),
    );
    emit("exception", {}, undefined, 17, "boom");
    emit("everr.browser.page_view");
    await flush();

    expect(sentRecords().map((r) => r.eventName)).toEqual(["everr.browser.page_view"]);
  });

  it("sees a logger.* record, whose event name is empty", async () => {
    const seen: string[] = [];
    [emit, flush, exitFlush, emitSpan] = makeEmitter(
      () => ({}),
      (item) => {
        if (item.kind === "log") seen.push(item.eventName);
        return item;
      },
    );
    // This is the shape that logger.info() sends.
    emit("", { feature: "billing" }, undefined, 9, "checkout started");
    await flush();
    expect(seen).toEqual([""]);
    expect(sentRecords()[0].body).toEqual({ stringValue: "checkout started" });
  });

  it("drops the item and warns one time when the hook throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    [emit, flush, exitFlush, emitSpan] = makeEmitter(
      () => ({}),
      () => {
        throw new Error("bad hook");
      },
    );
    // The hook operates in a listener of the page. Thus its error must not go
    // to the page.
    expect(() => emit("everr.browser.page_view")).not.toThrow();
    emit("everr.browser.page_view");
    emitSpan("a".repeat(32), "b".repeat(16), "GET /api", 1, 2, {});
    await flush();

    // The SDK sent nothing: an item that did not go through the hook must not
    // go on the wire.
    expect(sent).toHaveLength(0);
    // Three items, one warning.
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("exit budget and transport hardening", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    [emit, flush, exitFlush, emitSpan] = makeEmitter();
  });

  it("truncates exit spans to a quarter of the keepalive budget, oldest first", () => {
    const filler = "x".repeat(3000);
    for (let i = 0; i < 30; i++) {
      emitSpan("a".repeat(32), "b".repeat(16), `span-${i}`, 1, 2, { filler });
    }
    exitFlush();
    const traces = sent.find((b) => b.url.endsWith("/v1/traces"));
    expect(traces?.keepalive).toBe(true);
    expect(traces?.bodyLength).toBeLessThanOrEqual(16_000);
    const payload = traces?.payload as unknown as {
      resourceSpans: Array<{
        scopeSpans: Array<{ spans: Array<{ name: string }> }>;
      }>;
    };
    const names = payload.resourceSpans[0].scopeSpans[0].spans.map((s) => s.name);
    expect(names.length).toBeLessThan(30);
    // The most recent spans stay, because the code removes the spans at the
    // front of the queue first.
    expect(names.at(-1)).toBe("span-29");
  });

  it("sends nothing when the one record in the queue is above the budget", () => {
    // The record alone is larger than the keepalive limit. A payload that
    // carries it makes fetch refuse the request, and thus the batch is lost
    // without a record of the loss. The code discards it and sends no payload.
    emit("everr.browser.interaction.click", { filler: "x".repeat(70_000) });
    exitFlush();
    expect(sent.find((b) => b.url.endsWith("/v1/logs"))).toBeUndefined();
  });

  it("shares the exit budget: queued spans shrink what log records may fill", () => {
    const filler = "x".repeat(3000);
    for (let i = 0; i < 4; i++) {
      emitSpan("a".repeat(32), "b".repeat(16), `span-${i}`, 1, 2, { filler });
    }
    for (let i = 0; i < 20; i++) emit("everr.browser.interaction.click", { filler });
    exitFlush();
    const logs = sent.find((b) => b.url.endsWith("/v1/logs"));
    const traces = sent.find((b) => b.url.endsWith("/v1/traces"));
    expect(traces).toBeDefined();
    expect((logs?.bodyLength ?? 0) + (traces?.bodyLength ?? 0)).toBeLessThanOrEqual(64_000);
  });

  it("swallows a synchronously-throwing fetch on every delivery path", async () => {
    // Change the behavior of the fetch mock captured at module load so this
    // test exercises the transport's synchronous failure path.
    stubTransportFetch(
      vi.fn(() => {
        throw new Error("blocked");
      }),
    );
    const [emitB, flushB, exitFlushB, emitSpanB] = createEmitter(
      fetchSend("https://ingest.example/v1/logs", "https://ingest.example/v1/traces", undefined),
      true,
      {},
      { name: "@everr/otel-web", version: "test" },
      () => ({}),
    );
    emitB("everr.browser.page_view");
    emitSpanB("a".repeat(32), "b".repeat(16), "GET /x", 1, 2, {});
    await expect(flushB()).resolves.toBeUndefined();
    emitB("everr.browser.page_view");
    expect(() => exitFlushB()).not.toThrow();
  });
});

describe("a caller-supplied send owns delivery", () => {
  type Delivered = { signal: string; body: string };

  function makeSendEmitter(
    send: (signal: string, body: string) => unknown,
    truncateAtExit = false,
  ) {
    return createEmitter(
      send,
      truncateAtExit,
      {},
      { name: "@everr/otel-web", version: "test" },
      () => ({}),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("ships the whole exit batch: no keepalive budget applies", () => {
    const delivered: Delivered[] = [];
    const [emitC, , exitFlushC] = makeSendEmitter((signal, body) => {
      delivered.push({ signal, body });
    });

    // Under MAX_BATCH_SIZE so nothing auto-flushes: the exit path sees the
    // whole queue, and the payload is comfortably past the keepalive budget.
    const filler = "x".repeat(4000);
    for (let i = 0; i < 20; i++) emitC("everr.browser.interaction.click", { filler, i });
    exitFlushC();

    const logs = delivered.find((d) => d.signal === "logs");
    expect(logs).toBeDefined();
    expect(logs?.body.length).toBeGreaterThan(64_000);
    const payload = JSON.parse(logs?.body ?? "{}") as {
      resourceLogs: Array<{
        scopeLogs: Array<{ logRecords: unknown[] }>;
      }>;
    };
    expect(payload.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(20);
  });

  it("still truncates when the transport asks for it", () => {
    const delivered: Delivered[] = [];
    const [emitC, , exitFlushC] = makeSendEmitter((signal, body) => {
      delivered.push({ signal, body });
    }, true);

    // Under MAX_BATCH_SIZE so nothing auto-flushes: the exit path sees the
    // whole queue, and the payload is comfortably past the keepalive budget.
    const filler = "x".repeat(4000);
    for (let i = 0; i < 20; i++) emitC("everr.browser.interaction.click", { filler, i });
    exitFlushC();

    expect(delivered[0].body.length).toBeLessThanOrEqual(64_000);
  });

  it("swallows a synchronously-throwing send", async () => {
    const [emitC, flushC, exitFlushC] = makeSendEmitter(() => {
      throw new Error("host refused");
    });

    emitC("everr.browser.page_view");
    await expect(flushC()).resolves.toBeUndefined();
    emitC("everr.browser.page_view");
    expect(() => exitFlushC()).not.toThrow();
  });

  it("swallows a rejecting send", async () => {
    const [emitC, flushC] = makeSendEmitter(() => Promise.reject(new Error("proxy down")));

    emitC("everr.browser.page_view");
    await expect(flushC()).resolves.toBeUndefined();
  });

  it("flush awaits the promise send returns", async () => {
    let settled = false;
    const [emitC, flushC] = makeSendEmitter(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            settled = true;
            resolve();
          }, 50),
        ),
    );

    emitC("everr.browser.page_view");
    const pending = flushC();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(50);
    await pending;
    expect(settled).toBe(true);
  });
});

describe("observe", () => {
  it("sees each log and span that beforeSend keeps, as the hook returned it", () => {
    const seen: SendEvent[] = [];
    const [log, , , span, now] = makeEmitter(
      undefined,
      (item) =>
        item.kind === "log" && item.eventName === "dropped"
          ? null
          : { ...item, attributes: { ...item.attributes, scrubbed: true } },
      (item) => seen.push(item),
    );
    log("kept");
    log("dropped");
    span("a".repeat(32), "b".repeat(16), "request", 0, 1, {});
    now("segment", {}, 1, "[]");
    expect(
      seen.map((item) => [item.kind, item.kind === "log" ? item.eventName : item.name]),
    ).toEqual([
      ["log", "kept"],
      ["span", "request"],
      ["log", "segment"],
    ]);
    expect(seen.every((item) => item.attributes.scrubbed)).toBe(true);
  });
});

describe("emitNow, the path of the recording Segments", () => {
  it("sends one record on its own request, outside the queue and without keepalive", async () => {
    const [queued, flushQueue, , , emitNow] = makeEmitter();
    queued("page_view");
    await emitNow(
      "everr.browser.recording.segment",
      { "everr.recording.segment.index": 0 },
      1_000,
      "[]",
    )?.[1]();
    expect(sent).toHaveLength(1);
    expect(sent[0].keepalive).toBeFalsy();
    const [record] = sent[0].payload.resourceLogs[0].scopeLogs[0].logRecords;
    expect(record).toMatchObject({
      eventName: "everr.browser.recording.segment",
      timeUnixNano: "1000000000",
    });
    expect(record.body).toEqual({ stringValue: "[]" });
    await flushQueue();
    expect(sent).toHaveLength(2);
  });

  it("passes the record's own session to the envelope, so the session is not read", async () => {
    const envelope = vi.fn((session?: string) => ({ "session.id": session ?? "read" }));
    const [queued, flushQueue, , , emitNow] = makeEmitter(envelope);
    await emitNow("segment", { "session.id": "stream-session" }, 1, "[]")?.[1]();
    queued("page_view");
    await flushQueue();
    expect(envelope.mock.calls).toEqual([["stream-session"], [undefined]]);
  });

  it("goes through beforeSend, and a null drops it without a request", () => {
    const [, , , , emitNow] = makeEmitter(undefined, () => null);
    expect(emitNow("segment", {}, 1, "[]")).toBeUndefined();
    expect(sent).toEqual([]);
  });
});

describe("emitNow delivery", () => {
  let requests: { encoding?: string; body: unknown }[];
  const segment = (beforeSend?: BeforeSend, send?: Send) => {
    requests = [];
    stubTransportFetch(
      vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        const encoding = ((init?.headers ?? {}) as Record<string, string>)["Content-Encoding"];
        requests.push({ encoding, body: init?.body });
        return Promise.resolve(new Response(null, { status: 200 }));
      }),
    );
    const [, , , , emitNow] = createEmitter(
      send ??
        fetchSend("https://ingest.example/v1/logs", "https://ingest.example/v1/traces", undefined),
      !send,
      {},
      { name: "@everr/otel-web", version: "test" },
      () => ({}),
      beforeSend,
    );
    return (body = "[]") => emitNow("everr.browser.recording.segment", {}, 1, body)!;
  };
  const record = (payload: string) =>
    JSON.parse(payload).resourceLogs[0].scopeLogs[0].logRecords[0];

  it("gives the payload, and sends it plain or as the gzipped copy it is given", async () => {
    const [payload, send, gzip] = segment()('["payload"]');
    expect(gzip).toBe(true);
    expect(record(payload).body).toEqual({ stringValue: '["payload"]' });
    const zipped = new ArrayBuffer(4);
    expect(await send(zipped)).toBeInstanceOf(Response);
    await send();
    expect(requests).toEqual([
      { encoding: "gzip", body: zipped },
      { encoding: undefined, body: payload },
    ]);
  });

  it("tells a host sender apart, which takes text only", () => {
    const [, , gzip] = segment(undefined, () => {})();
    expect(gzip).toBe(false);
  });

  it("rejects when the transport fails", async () => {
    const [, send] = segment()();
    stubTransportFetch(vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(send()).rejects.toThrow("Failed to fetch");
  });

  it("shows beforeSend the event name as the body, and sends the real body", () => {
    const bodies: unknown[] = [];
    const [payload] = segment((item) => {
      if (item.kind === "log") bodies.push(item.body);
      return item.kind === "log" ? { ...item, body: "changed", attributes: { kept: 1 } } : item;
    })("[1,2]");
    expect(bodies).toEqual(["everr.browser.recording.segment"]);
    expect(record(payload).body).toEqual({ stringValue: "[1,2]" });
    expect(record(payload).attributes).toContainEqual({ key: "kept", value: { intValue: "1" } });
  });
});

describe("everr.route.pattern", () => {
  const page = (path: string) => createSessionContext(`https://app.test${path}`, undefined)[1]();
  const onPage = (path: string) => {
    const context = page(path);
    return () => pageAttrs(context);
  };
  const route = (record: { attributes: Array<{ key: string; value: object }> }) =>
    record.attributes.find(({ key }) => key === "everr.route.pattern")?.value;

  afterEach(() => {
    setRouteResolver(null);
  });

  it("is derived from the page of each item", async () => {
    const [emitLog, flushQueue, , emitSpanItem] = makeEmitter(onPage("/blog/hello"));
    setRouteResolver({ page: (url) => (url.endsWith("/blog/hello") ? "/blog/$slug" : null) });
    emitLog("everr.test.log", pageAttrs(page("/other")));
    emitLog("everr.test.log");
    await flushQueue();
    const [other, blog] = sentRecords();
    expect(route(other)).toBeUndefined();
    expect(route(blog)).toEqual({ stringValue: "/blog/$slug" });

    emitSpanItem("a".repeat(32), "b".repeat(16), "work", 1, 2, {});
    await flushQueue();
    const { resourceSpans } = sent.at(-1)!.payload as unknown as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: OtlpSpan[] }> }>;
    };
    expect(route(resourceSpans[0].scopeSpans[0].spans[0])).toEqual({ stringValue: "/blog/$slug" });
  });

  it("uses a resolver that learns the pattern after the record is built", async () => {
    const [emitLog, flushQueue] = makeEmitter(onPage("/dashboard"));
    const learned = new Map<string, string>();
    setRouteResolver({ page: (url) => learned.get(url) });
    emitLog("everr.test.log");
    learned.set("https://app.test/dashboard", "/dashboard");
    await flushQueue();
    expect(route(sentRecords()[0])).toEqual({ stringValue: "/dashboard" });
  });

  it("keeps a route that beforeSend or the record set before the resolver exists", async () => {
    const [emitLog, flushQueue] = makeEmitter(onPage("/a"), (item) => {
      if (item.kind === "log" && item.eventName === "hooked")
        item.attributes["everr.route.pattern"] = "/from-hook";
      return item;
    });
    emitLog("hooked");
    emitLog("explicit", { "everr.route.pattern": "/from-record" });
    emitLog("plain");
    setRouteResolver({ page: () => "/resolved" });
    await flushQueue();
    expect(sentRecords().map(route)).toEqual([
      { stringValue: "/from-hook" },
      { stringValue: "/from-record" },
      { stringValue: "/resolved" },
    ]);
  });

  it("is visible to beforeSend and onRecord when the resolver knows the page", async () => {
    setRouteResolver({ page: () => "/resolved" });
    const seen: unknown[] = [];
    const [emitLog, flushQueue] = makeEmitter(
      onPage("/a"),
      (item) => {
        seen.push(item.attributes["everr.route.pattern"]);
        return item;
      },
      (item) => {
        seen.push(item.attributes["everr.route.pattern"]);
      },
    );
    emitLog("everr.test.log");
    await flushQueue();
    expect(seen).toEqual(["/resolved", "/resolved"]);
    expect(route(sentRecords()[0])).toEqual({ stringValue: "/resolved" });
  });

  it("stays off when a beforeSend allow-list removes a route it saw", async () => {
    setRouteResolver({ page: () => "/resolved" });
    const [emitLog, flushQueue, , emitSpanItem] = makeEmitter(onPage("/a"), (item) => ({
      ...item,
      attributes: { "everr.test.keep": item.attributes["everr.test.keep"] },
    }));
    emitLog("everr.test.log", { "everr.test.keep": 1, "everr.test.other": 2 });
    await flushQueue();
    expect(sentRecords()[0].attributes.map(({ key }) => key)).toEqual(["everr.test.keep"]);
    emitSpanItem("a".repeat(32), "b".repeat(16), "work", 1, 2, { "everr.test.keep": 1 });
    await flushQueue();
    const { resourceSpans } = sent.at(-1)!.payload as unknown as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: OtlpSpan[] }> }>;
    };
    expect(route(resourceSpans[0].scopeSpans[0].spans[0])).toBeUndefined();
  });

  it("sends no late route when beforeSend sets it to null", async () => {
    const [emitLog, flushQueue] = makeEmitter(onPage("/a"), (item) => {
      if (item.kind === "log" && item.eventName === "opt-out")
        item.attributes["everr.route.pattern"] = null;
      return item;
    });
    emitLog("opt-out");
    emitLog("plain");
    setRouteResolver({ page: () => "/resolved" });
    await flushQueue();
    expect(sentRecords().map(route)).toEqual([undefined, { stringValue: "/resolved" }]);
  });

  it("routes a queued record after 20 navigations", async () => {
    const [emitLog, flushQueue] = makeEmitter(onPage("/first"));
    emitLog("everr.test.log");
    for (let i = 0; i < 20; i++) emitLog("everr.test.log", pageAttrs(page(`/later/${i}`)));
    setRouteResolver({ page: (url) => (url.endsWith("/first") ? "/first" : "/later") });
    await flushQueue();
    expect(route(sentRecords()[0])).toEqual({ stringValue: "/first" });
  });

  it("routes a record of a page 20 navigations back (INP)", async () => {
    const [emitLog, flushQueue] = makeEmitter(onPage("/current"));
    const old = page("/old");
    for (let i = 0; i < 20; i++) emitLog("everr.test.log", pageAttrs(page(`/later/${i}`)));
    emitLog("everr.test.log", pageAttrs(old));
    setRouteResolver({ page: (url) => (url.endsWith("/old") ? "/old" : "/other") });
    await flushQueue();
    expect(route(sentRecords().at(-1)!)).toEqual({ stringValue: "/old" });
  });

  it("is on the exit flush when it comes late, and the exit budget measures it", () => {
    const [emitLog, , exit] = makeEmitter(onPage("/a"));
    for (let i = 0; i < 30; i++)
      emitLog("everr.test.log", { "everr.test.filler": "x".repeat(1800) });
    setRouteResolver({ page: () => "/route".padEnd(400, "r") });
    exit();
    const records = sentRecords();
    expect(records.length).toBeGreaterThan(0);
    expect(records.length).toBeLessThan(30);
    expect(records.every((record) => route(record) !== undefined)).toBe(true);
    expect(new Blob([JSON.stringify(sent[0].payload)]).size).toBeLessThanOrEqual(64_000);
  });

  it("is on a record sent alone with emitNow", () => {
    setRouteResolver({ page: () => "/segments" });
    const [, , , , emitNow] = makeEmitter(onPage("/a"));
    const [payload] = emitNow("everr.browser.recording.segment", {}, 1, "[]")!;
    const [record] = JSON.parse(payload).resourceLogs[0].scopeLogs[0].logRecords;
    expect(route(record)).toEqual({ stringValue: "/segments" });
  });

  it("is not retried for a record already sent with emitNow", async () => {
    const page = vi.fn(() => undefined);
    setRouteResolver({ page });
    const [, flushQueue, , , emitNow] = makeEmitter(onPage("/a"));
    emitNow("everr.browser.recording.segment", {}, 1, "[]");
    await flushQueue();
    expect(page).toHaveBeenCalledTimes(1);
  });
});
