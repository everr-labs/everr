// @vitest-environment node
//
// The server part of new WebSDK(). There is no window, no document, and no
// pipeline in this package. The constructor connects to the OpenTelemetry SDK
// that the app registered, through the globals of @opentelemetry/api. The logger
// and captureError use the LoggerProvider of the app, and their records go into
// its active trace context. If the app registers no SDK, the API supplies
// functions that do nothing, give no warning, and make no structure.
import { setLogger } from "@everr/otel-errors/core";
import { context, SpanStatusCode, trace } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  captureError,
  identify,
  logger,
  setAttributes,
  setRouteResolver,
  tracer,
  WebSDK,
} from "./server.js";

let logExporter: InMemoryLogRecordExporter;
let spanExporter: InMemorySpanExporter;
let loggerProvider: LoggerProvider;
let tracerProvider: BasicTracerProvider;
let client: WebSDK | undefined;

function registerSdk(): void {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  logExporter = new InMemoryLogRecordExporter();
  loggerProvider = new LoggerProvider({
    processors: [new SimpleLogRecordProcessor(logExporter)],
  });
  logs.setGlobalLoggerProvider(loggerProvider);
  // The otel-errors package finds its logger one time, at the first use of the
  // shared client. Thus a test that installs a different provider must connect
  // the logger again. An app gets that connection from
  // ErrorsInstrumentation.setLoggerProvider.
  setLogger(loggerProvider.getLogger("test"));
  spanExporter = new InMemorySpanExporter();
  tracerProvider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(spanExporter)],
  });
  trace.setGlobalTracerProvider(tracerProvider);
}

beforeEach(() => {
  registerSdk();
});

afterEach(async () => {
  await client?.shutdown();
  client = undefined;
  await loggerProvider.shutdown();
  await tracerProvider.shutdown();
  context.disable();
  logs.disable();
  trace.disable();
  vi.restoreAllMocks();
});

describe("init (server)", () => {
  // The warning occurs only before the first call to new WebSDK() in the
  // module. Fresh modules give that state, whatever ran before this test.
  it("gates logger on init but never gates error capture", async () => {
    vi.resetModules();
    const { captureError, logger, WebSDK } = await import("./server.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logger.info("before init");
    expect(warn).toHaveBeenCalledTimes(1);
    // On the server, an error report needs no WebSDK. The first call to
    // captureError connects the shared otel-errors client. Thus this report
    // goes to the provider.
    captureError(new Error("before init"));
    expect(logExporter.getFinishedLogRecords()).toHaveLength(1);

    client = new WebSDK({ serviceName: "everr-docs-test" });
    await client.shutdown();
    client = undefined;
    warn.mockClear();

    logger.info("after shutdown");
    expect(warn).not.toHaveBeenCalled();
    // There is still one record. The logger stopped, but the error path
    // continues to operate.
    captureError(new Error("after shutdown"));
    expect(logExporter.getFinishedLogRecords()).toHaveLength(2);
  });

  it("emits custom logs through the app's LoggerProvider", () => {
    client = new WebSDK({ serviceName: "everr-docs-test" });
    logger.info("ssr render done", { "everr.render.ms": 12 });

    const [record] = logExporter.getFinishedLogRecords();
    expect(record.severityNumber).toBe(9);
    expect(record.severityText).toBe("INFO");
    expect(record.body).toBe("ssr render done");
    expect(record.attributes["everr.render.ms"]).toBe(12);
    expect(record.attributes).not.toHaveProperty("session.id");
  });

  it("correlates logs with the active span context", () => {
    client = new WebSDK({ serviceName: "everr-docs-test" });
    trace.getTracer("test").startActiveSpan("request", (span) => {
      logger.warn("inside the request");
      span.end();
    });

    const [record] = logExporter.getFinishedLogRecords();
    const [span] = spanExporter.getFinishedSpans();
    expect(record.spanContext?.traceId).toBe(span.spanContext().traceId);
    expect(record.spanContext?.spanId).toBe(span.spanContext().spanId);
  });

  it("exports a tracer using the app's provider and async context without a WebSDK", async () => {
    await tracer.startActiveSpan("checkout", async (parent) => {
      await Promise.resolve();
      tracer.startSpan("prepare checkout").end();
      parent.end();
    });
    const [child, parent] = spanExporter.getFinishedSpans();
    expect(child.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
    expect(child.spanContext().traceId).toBe(parent.spanContext().traceId);
    expect(child.kind).toBe(0);
    expect(parent.instrumentationScope.name).toBe("@everr/otel-web");
  });

  it("reports captureError with the shared exception wire contract", () => {
    client = new WebSDK({ serviceName: "everr-docs-test" });
    captureError(new Error("ssr boom"), { "everr.loader.route": "/x" });

    const [record] = logExporter.getFinishedLogRecords();
    expect(record.eventName).toBe("exception");
    expect(record.severityNumber).toBe(17);
    const a = record.attributes;
    expect(a["exception.type"]).toBe("Error");
    expect(a["exception.message"]).toBe("ssr boom");
    expect(a["exception.stacktrace"]).toContain("ssr boom");
    // A manual capture carries no mechanism attribute. Its absence means
    // manual.
    expect(a["everr.error.mechanism"]).toBeUndefined();
    expect(a["everr.loader.route"]).toBe("/x");
  });

  it("marks the active span as errored, matching otel-errors", () => {
    client = new WebSDK({ serviceName: "everr-docs-test" });
    trace.getTracer("test").startActiveSpan("request", (span) => {
      captureError(new Error("boom"));
      span.end();
    });

    const [span] = spanExporter.getFinishedSpans();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.status.message).toBe("Error: boom");
    expect(span.events.map((e) => e.name)).toContain("exception");
  });

  it("treats init options as inert: no pipeline, no network, no lifecycle", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    client = new WebSDK({
      serviceName: "everr-docs-test",
      ingestKey: "sk_everr_test",
      endpoint: "https://ingest.example.com",
      // The server accepts this option and ignores it. The instrumentations
      // belong to the pipeline of the browser.
      instrumentations: [
        () => {
          throw new Error("must never run on the server");
        },
      ],
    });
    logger.info("still rides the app's SDK");
    await client.flush();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logExporter.getFinishedLogRecords()).toHaveLength(1);

    // The identity and the ambient context belong to the browser. On the server
    // these functions throw no error, and they write nothing.
    identify("u_123", { plan: "pro" });
    setAttributes({ "everr.tenant.id": "acme" });
    setRouteResolver({ page: () => "/blog/$slug" });
    logger.info("after identify");
    const [, record] = logExporter.getFinishedLogRecords();
    expect(Object.keys(record.attributes)).toHaveLength(0);
  });

  it("is a structural no-op when no OTel SDK is registered", async () => {
    logs.disable();
    trace.disable();
    // This is the condition of a process with no SDK: the logger of the API
    // that does nothing. The test connects that logger again, and thus it
    // removes the connection from registerSdk. A true process with no SDK never
    // makes that connection.
    setLogger(logs.getLogger("test"));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    client = new WebSDK({ serviceName: "everr-docs-test" });
    tracer.startActiveSpan("no provider", (span) => {
      expect(span.isRecording()).toBe(false);
      span.end();
    });
    logger.info("into the void");
    captureError(new Error("also into the void"));
    await client.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logExporter.getFinishedLogRecords()).toHaveLength(0);
  });
});

describe("inert shared-code surface", () => {
  it("instrumentation factories and the anonymized mode resolve as no-ops in the server graph", async () => {
    const {
      errors,
      interactions,
      network,
      pageviews,
      performance: performanceInstrumentation,
      profiling,
      setAnonymized,
    } = await import("./server.js");
    setAnonymized(false);
    const noopContext = {} as never;
    for (const instrumentation of [
      errors({ ignore: ["x"] }),
      pageviews(),
      interactions(),
      performanceInstrumentation(),
      profiling({ spans: ["app.load"] }),
      network({ propagateTo: [] } as never),
    ]) {
      expect(instrumentation(noopContext)).toBeUndefined();
    }
  });

  it("runs beforeSend on the server too, so isomorphic logger calls match", async () => {
    client = new WebSDK({
      serviceName: "everr-docs-test",
      beforeSend: (item) => ({
        ...item,
        attributes: { ...item.attributes, "user.email": "[redacted]" },
      }),
    });
    logger.info("checkout", { "user.email": "a@b.com" });
    await client.flush();
    const [record] = logExporter.getFinishedLogRecords();
    expect(record.attributes["user.email"]).toBe("[redacted]");
  });

  it("beforeSend can drop a server record", async () => {
    client = new WebSDK({
      serviceName: "everr-docs-test",
      beforeSend: () => null,
    });
    logger.info("dropped");
    await client.flush();
    expect(logExporter.getFinishedLogRecords()).toHaveLength(0);
  });

  it("drops a server record when beforeSend throws, without reaching the caller", async () => {
    client = new WebSDK({
      serviceName: "everr-docs-test",
      beforeSend: () => {
        throw new Error("bad hook");
      },
    });
    expect(() => logger.info("dropped")).not.toThrow();
    await client.flush();
    expect(logExporter.getFinishedLogRecords()).toHaveLength(0);
  });

  it("drops nullish log attributes, same as the browser emitter", async () => {
    client = new WebSDK({ serviceName: "everr-docs-test" });
    logger.warn("partial attrs", {
      "everr.kept": "yes",
      "everr.dropped": null,
      "everr.gone": undefined,
    });
    await client.flush();
    const [record] = logExporter.getFinishedLogRecords();
    expect(record.attributes).toEqual({ "everr.kept": "yes" });
  });
});
