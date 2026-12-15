import {
  createRequestTelemetryMiddleware,
  createServerFnTelemetryMiddleware,
  type RouterLike,
} from "@everr/tanstack-start-otel";
import { isNotFound, isRedirect } from "@tanstack/react-router";
import { createCsrfMiddleware, createStart } from "@tanstack/react-start";
import { getRouter } from "@/router";

export const startInstance = createStart(() => ({
  requestMiddleware: [
    // A start instance replaces Start's default CSRF check, so it is restated here.
    createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" }),
    // Annotated so the router type does not flow back into this module:
    // routeTree.gen binds Register to getRouter.
    createRequestTelemetryMiddleware({
      router: (): RouterLike => getRouter(),
      tracerName: "everr-docs.server",
    }),
  ],
  functionMiddleware: [
    createServerFnTelemetryMiddleware({
      tracerName: "everr-docs.server_fn",
      // A missing page or a redirect is an answer, not a fault.
      isExpectedError: (error) => isNotFound(error) || isRedirect(error),
    }),
  ],
}));
