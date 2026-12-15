import { randomUUID } from "node:crypto";
import { ErrorsInstrumentation } from "@everr/otel-errors";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { env } from "@/env";

// `everr local start` listens here.
const LOCAL_COLLECTOR = "http://127.0.0.1:54318";

declare global {
  // Vite reloads server modules in development; one SDK per process.
  var __everrDocsTelemetry: NodeSDK | null | undefined;
}

/**
 * Starts the OpenTelemetry SDK for the docs server, once per process. It
 * exports to OTEL_EXPORTER_OTLP_ENDPOINT, with OTEL_EXPORTER_OTLP_HEADERS
 * (read by the exporters), or to the local collector in development. With
 * neither it starts nothing and the OTel API stays a no-op.
 */
export function startServerTelemetry(): NodeSDK | null {
  globalThis.__everrDocsTelemetry ??= createSdk();
  return globalThis.__everrDocsTelemetry;
}

function createSdk(): NodeSDK | null {
  const endpoint =
    env.OTEL_EXPORTER_OTLP_ENDPOINT ?? (env.NODE_ENV === "development" ? LOCAL_COLLECTOR : null);
  if (!endpoint) return null;

  const url = (signal: "traces" | "metrics" | "logs") =>
    `${endpoint.replace(/\/+$/, "")}/v1/${signal}`;

  const sdk = new NodeSDK({
    // The browser half is everr-docs-web; the two join through traceparent.
    resource: resourceFromAttributes({
      "service.name": "everr-docs",
      "service.namespace": "everr",
      "service.instance.id": randomUUID(),
      "deployment.environment.name": env.NODE_ENV,
      ...(env.VITE_COMMIT_SHA ? { "service.version": env.VITE_COMMIT_SHA } : {}),
    }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: url("traces") }))],
    logRecordProcessors: [new BatchLogRecordProcessor(new OTLPLogExporter({ url: url("logs") }))],
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: url("metrics") }),
      }),
    ],
    instrumentations: [
      // Records uncaught exceptions and unhandled rejections. Nitro keeps its
      // own listeners, so the server stays up as it did before.
      new ErrorsInstrumentation(),
      // fetch() calls, such as the newsletter's call to Brevo.
      new UndiciInstrumentation(),
      new RuntimeNodeInstrumentation(),
    ],
  });
  sdk.start();
  return sdk;
}
