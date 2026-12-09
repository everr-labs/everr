import { captureError } from "@everr/otel-errors";
import type { Attributes, Tracer } from "@opentelemetry/api";
import { SpanKind } from "@opentelemetry/api";
import { recordServerFunctionName } from "./server-fn-name.js";

export interface ServerFnTelemetryOptions {
  /**
   * Errors the app treats as control flow rather than faults, so they are not
   * captured. TanStack Start signals `redirect()` and `notFound()` as thrown
   * values, and apps add their own expected messages on top.
   */
  isExpectedError?: (error: unknown) => boolean;
  /** Tracer name for the server-function span. */
  tracerName?: string;
}

export type ServerFunctionMeta = {
  id: string;
  name: string;
  filename: string;
};

export async function instrumentServerFunction<T>(
  run: () => T | Promise<T>,
  {
    tracer,
    request,
    serverFnMeta,
    isExpectedError,
    setResponseStatus,
  }: {
    tracer: Tracer;
    request: Request | undefined;
    serverFnMeta: ServerFunctionMeta | undefined;
    isExpectedError?: (error: unknown) => boolean;
    setResponseStatus?: (status: number) => void;
  },
) {
  // Report the name to the transport wrapper, which only sees the opaque
  // /_serverFn/<id> path: it renames its SERVER span and the x-everr-route
  // echo to `/_serverFn/{name}` once the response settles.
  const ownsRequest = serverFnMeta ? recordServerFunctionName(serverFnMeta.name) : false;

  const attributes = serverFunctionAttributes(request, serverFnMeta);

  return tracer.startActiveSpan(
    serverFnMeta ? `serverFn ${serverFnMeta.name}` : "serverFn",
    {
      attributes,
      kind: SpanKind.INTERNAL,
    },
    async (span) => {
      try {
        return await run();
      } catch (error) {
        // Start serializes every thrown error into a 200 response, so a call
        // with invalid input would look healthy on the SERVER span.
        if (ownsRequest && isInputValidationError(error)) setResponseStatus?.(400);
        if (!isExpectedError?.(error)) {
          captureError(error, {
            ...attributes,
            "everr.error.source": "server_fn",
          });
        }
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * A server function invocation is not an RPC, so it does not borrow the
 * `rpc.*` conventions: it describes itself under `everr.server_function.*`.
 * The span stays INTERNAL — over HTTP it nests inside the framework's
 * `POST /_serverFn/:id` SERVER span, which already counts the inbound
 * request, and in-process it is a plain function call with no request of
 * its own. `transport` records that split explicitly.
 */
function serverFunctionAttributes(
  request: Request | undefined,
  serverFnMeta: ServerFunctionMeta | undefined,
): Attributes {
  return {
    ...(serverFnMeta ? { "everr.server_function.name": serverFnMeta.name } : {}),
    "everr.server_function.transport": request ? "http" : "in-process",
  };
}

/**
 * Start runs a Standard Schema validator (Zod, Valibot, ArkType) and throws a
 * plain `Error` whose message is the JSON-encoded issue list. A `ZodError` the
 * handler itself throws is named `ZodError`, so it stays a server fault.
 */
function isInputValidationError(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== "Error" || !error.message.startsWith("[")) {
    return false;
  }
  try {
    const [issue] = JSON.parse(error.message);
    return typeof issue?.message === "string";
  } catch {
    return false;
  }
}
