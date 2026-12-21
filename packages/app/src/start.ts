import {
  createRequestTelemetryMiddleware,
  createServerFnTelemetryMiddleware,
  type RouterLike,
} from "@everr/tanstack-start-otel";
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { expectedOrganizationHeaders } from "#app/lib/expected-organization.ts";
import { getRouter } from "#app/router.tsx";
import { denyFramingMiddleware } from "#app/server/deny-framing.ts";
import { isExpectedServerFunctionError } from "#app/telemetry/expected-errors.ts";
import { withTelemetryIdentityScope } from "#app/telemetry/identity.ts";

export const startInstance = createStart(() => ({
  // Loaders depend on browser state (localStorage, auth cookies via the
  // client); the app ships as an SPA shell, so routes never render on the
  // server.
  defaultSsr: false,
  requestMiddleware: [
    // Defining requestMiddleware replaces TanStack's default CSRF check for
    // server functions, so it has to be listed here explicitly.
    createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" }),
    denyFramingMiddleware,
    createMiddleware({ type: "request" }).server(({ next }) =>
      withTelemetryIdentityScope(() => next()),
    ),
    createRequestTelemetryMiddleware({
      // Annotated so the router type does not flow back into this module:
      // routeTree.gen binds Register to getRouter, which would make the start
      // instance and the router mutually inferred.
      router: (): RouterLike => getRouter(),
      tracerName: "everr-app.server",
    }),
  ],
  functionMiddleware: [
    createMiddleware({ type: "function" }).client(({ next }) =>
      next({ headers: expectedOrganizationHeaders() }),
    ),
    createServerFnTelemetryMiddleware({
      isExpectedError: isExpectedServerFunctionError,
      tracerName: "everr-app.server_fn",
    }),
  ],
}));
