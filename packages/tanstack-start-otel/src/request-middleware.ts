import { captureError } from "@everr/otel-errors";
import type { Attributes, TextMapGetter } from "@opentelemetry/api";
import { context, propagation, SpanKind, trace } from "@opentelemetry/api";
import { createMiddleware } from "@tanstack/react-start";
import { type RouterLike, routeTemplate } from "./route-template.js";
import { runWithServerFunctionName, type ServerFunctionName } from "./server-fn-name.js";

export interface RequestTelemetryOptions {
  /**
   * The app's own router factory, called once and memoized.
   *
   * It must be the factory the app renders with, never a fresh
   * `createRouter`. On the server router-core caches the processed route tree
   * on `globalThis.__TSR_CACHE__` keyed only by route tree identity, blind to
   * the options that decide how the tree is processed (`routeMasks`,
   * `caseSensitive`). The first router built wins for the whole process, so a
   * second one configured differently inherits a tree that does not match its
   * own options and crashes in `findFlatMatch`, in production only.
   *
   * Lazy so importing this middleware does not pull the route tree, and the
   * app graph behind it, at module init.
   */
  router: () => RouterLike;
  /** Tracer name for the SERVER span. */
  tracerName?: string;
}

// Read W3C headers off a Fetch `Headers` object for context extraction.
const headersGetter: TextMapGetter<Headers> = {
  keys: (carrier) => [...carrier.keys()],
  get: (carrier, key) => carrier.get(key) ?? undefined,
};

/**
 * Global request middleware: every request Start serves, SSR and server
 * functions alike, gets a SERVER span named `<METHOD> <route-template>`.
 */
export const createRequestTelemetryMiddleware = ({
  router,
  tracerName = "tanstack-start.server",
}: RequestTelemetryOptions) => {
  const tracer = trace.getTracer(tracerName);
  // The rendering router does not exist yet when this middleware needs
  // http.route: Start builds it lazily further down the same request, bound to
  // that request's history. So matching gets its own router, from the app's
  // factory, built once per process.
  let matcher: RouterLike | undefined;

  return createMiddleware({
    type: "request",
  }).server(async ({ request, pathname, handlerType, next }) => {
    matcher ??= router();
    const route = routeTemplate(matcher, pathname);
    const method = request.method.toUpperCase();

    // A server function request carries only the opaque id in its path. Start
    // does not hand the name to request middleware, so the function middleware
    // reports it into this holder mid-flight and the route can settle on
    // `/_serverFn/{name}` once the call returns.
    const serverFn: ServerFunctionName | undefined = handlerType === "serverFn" ? {} : undefined;
    const resolved = () => (serverFn?.name ? `/_serverFn/${serverFn.name}` : route);
    // Reads `resolved()` rather than taking a route, so callers cannot pass a
    // route that has gone stale since the server function reported its name.
    const attrs = (extra?: Attributes): Attributes => {
      const current = resolved();
      return {
        "http.request.method": method,
        "url.path": pathname,
        ...(current === undefined ? {} : { "http.route": current }),
        ...extra,
      };
    };

    return tracer.startActiveSpan(
      route === undefined ? method : `${method} ${route}`,
      {
        // Continue a trace a first-party client started (the browser, or the CLI
        // injecting `traceparent`). No header extracts to an empty context, and
        // the span roots itself.
        attributes: attrs({
          "url.scheme": new URL(request.url).protocol.replace(/:$/, ""),
          ...clientAttributes(request),
        }),
        kind: SpanKind.SERVER,
      },
      propagation.extract(context.active(), request.headers, headersGetter),
      async (span) => {
        try {
          const result = await (serverFn
            ? runWithServerFunctionName(serverFn, () => next())
            : next());
          const final = resolved();

          // Echo the route so the browser SDK can stamp url.template on its
          // client span: the client tree has no server-only routes, so this
          // header is its only exact source. Immutable headers keep theirs.
          if (final !== undefined) {
            try {
              result.response.headers.set("x-everr-route", final);
            } catch {}
          }

          const status = result.response.status;
          span.setAttribute("http.response.status_code", status);
          if (status >= 500) {
            captureError(
              new Error(`HTTP ${status}`),
              attrs({
                "everr.error.source": "server.response",
                "http.response.status_code": status,
              }),
            );
          }
          return result;
        } catch (error) {
          captureError(
            error,
            attrs({
              "everr.error.source": "server.request",
            }),
          );
          throw error;
        } finally {
          // The name only arrives once the function middleware has run, so the
          // span is renamed here rather than at start.
          const final = resolved();
          if (final !== undefined && final !== route) {
            span.updateName(`${method} ${final}`);
            span.setAttribute("http.route", final);
          }
          span.end();
        }
      },
    );
  });
};

/**
 * Who sent the request. `client.address` comes from the runtime's `ip`
 * (srvx, which Start serves on), because only the server knows which
 * `X-Forwarded-For` hops to trust; the raw header is never read here.
 */
function clientAttributes(request: Request): Attributes {
  const userAgent = request.headers.get("user-agent");
  const address = "ip" in request && typeof request.ip === "string" ? request.ip : undefined;
  return {
    ...(userAgent ? { "user_agent.original": userAgent } : {}),
    ...(address ? { "client.address": address } : {}),
  };
}
