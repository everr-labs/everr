import type * as ServerTypes from "@tanstack/react-start/server";
import { trace } from "@opentelemetry/api";
import { createMiddleware } from "@tanstack/react-start";
import type { ServerFnTelemetryOptions } from "./server-fn-runtime.js";
import { instrumentServerFunction } from "./server-fn-runtime.js";

type ServerHelpers = Pick<typeof ServerTypes, "getRequest" | "setResponseStatus">;

/**
 * Global function middleware: one INTERNAL span per server-function call,
 * nested under the request's SERVER span.
 */
export const createServerFnTelemetryMiddleware = ({
  isExpectedError,
  tracerName = "tanstack-start.server_fn",
}: ServerFnTelemetryOptions = {}) => {
  const tracer = trace.getTracer(tracerName);

  // The server helpers reach into the server half, so they stay out of the
  // client bundle behind a dynamic import. Only the first call awaits it: once
  // the handles are stored, later calls read them synchronously and never yield.
  let helpers: ServerHelpers | undefined;
  let loading: Promise<ServerHelpers> | undefined;

  return createMiddleware({
    type: "function",
  }).server(({ next, serverFnMeta }) => {
    const start = ({ getRequest, setResponseStatus }: ServerHelpers) =>
      instrumentServerFunction(() => next(), {
        tracer,
        request: getRequest(),
        serverFnMeta,
        isExpectedError,
        setResponseStatus,
      });

    if (helpers) return start(helpers);

    loading ??= import("@tanstack/react-start/server").then(
      ({ getRequest, setResponseStatus }) => (helpers = { getRequest, setResponseStatus }),
    );
    return loading.then(start);
  });
};
