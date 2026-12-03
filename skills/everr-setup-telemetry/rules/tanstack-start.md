# TanStack Start Instrumentation

Use this rule for TanStack Start apps (Vite + Nitro, React). Read `vite-ssr.md` first: it owns the two-halves layout, environment split, and the browser-to-server seam. This rule adds only what TanStack Start changes.

## Browser Half

Follow `browser.md` for the `@everr/otel-web` setup. TanStack Start specifics:

- Construct the `WebSDK` from `getRouter()`, right after creating the router and registering it with the SDK's `page` resolver. Never construct it in a side-effect module imported by `src/routes/__root.tsx`: `routeTree.gen` evaluates `__root.tsx` before `getRouter()` runs, and the SDK emits the initial page view synchronously in its constructor, so that page view (and any early error) would have no `everr.route.pattern`.
- Guard the construction so it runs once, in the browser only: `getRouter()` also runs on the server for every request.
- Register the `page` resolver only, so pageviews and errors carry the route template (`/blog/$slug`) instead of raw paths.

Register no `request` resolver. Start prunes server-only routes from the client tree, so the browser cannot derive templates for the requests it makes and must not guess: they arrive on the server's `x-everr-route` echo, which `network()` reads into `url.template`.

```ts
// src/telemetry/client.ts
import { setRouteResolver, WebSDK /* , instrumentations */ } from "@everr/otel-web";
import { type RouterLike, routeTemplate } from "@everr/tanstack-start-otel";

let started = false;

/** Call from `getRouter()` right after creating the router. */
export function startBrowserTelemetry(router: RouterLike): void {
  if (started || typeof window === "undefined") return;
  started = true;
  // Before the constructor: it emits the initial page view synchronously.
  setRouteResolver({
    page: (url) => routeTemplate(router, new URL(url).pathname),
  });
  new WebSDK({/* options from browser.md */});
}
```

Validate the initial page view, not only later navigations: the newest `everr.browser.page_view` with `everr.navigation.type = 'initial'` must carry `everr.route.pattern`.

## Server Half

Follow `nodejs.md` for the NodeSDK setup module, including the hot-reload guard: `vite dev` runs the server in-process and re-evaluates on reload.

`@everr/tanstack-start-otel` ships both middlewares and the route-template derivation they share; its README documents the spans and attributes. Register them on the start instance, Start's own hook, which covers SSR and server functions alike.

```ts
// src/start.ts
import {
  createRequestTelemetryMiddleware,
  createServerFnTelemetryMiddleware,
  type RouterLike,
} from "@everr/tanstack-start-otel";
import { createCsrfMiddleware, createStart } from "@tanstack/react-start";
import { getRouter } from "@/router";
import { isExpectedServerFunctionError } from "@/telemetry/expected-errors";

export const startInstance = createStart(() => ({
  requestMiddleware: [
    createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" }),
    createRequestTelemetryMiddleware({ router: (): RouterLike => getRouter() }),
  ],
  functionMiddleware: [
    createServerFnTelemetryMiddleware({
      isExpectedError: isExpectedServerFunctionError,
    }),
  ],
}));
```

`src/server.ts` then needs no telemetry wrapper: export `createStartHandler(...)` directly and import the NodeSDK setup module for its side effect.

Four things bite here:

- **Pass the app's own router factory, never a fresh `createRouter`.** The server caches the processed route tree globally by tree identity, ignoring the options that decide how it is processed (`routeMasks`, `caseSensitive`), so the first router built wins for the process. A second, differently configured one makes every later render throw `Cannot read properties of null (reading 'get')`, in production only. Annotate the callback as `RouterLike` when `routeTree.gen` binds `Register` to `getRouter`, or the two infer through each other.
- **Defining a start instance replaces Start's default CSRF middleware.** Once `requestMiddleware` is set, include `createCsrfMiddleware()` in the array or server functions are left unprotected. Always pass `filter: (ctx) => ctx.handlerType === "serverFn"`, as Start's default does: unfiltered, it checks every request, and direct page loads (`Sec-Fetch-Site: none`) get a 403. If the app already defines `src/start.ts` without CSRF middleware, check before adding it that no server function is called from another origin (an embedded webview, another domain): those calls would start failing.
- **Disable the HTTP auto-instrumentation's incoming-request span** (`disableIncomingRequestInstrumentation: true`) so each request gets one SERVER span, not two.
- **Pass `isExpectedError`.** Start signals control flow with throwables, so `redirect()` and `notFound()` surface as thrown values inside server functions. Without this every redirect is captured as an error. Write the predicate yourself, since only the app knows which of its own failures are routine:

```ts
// src/telemetry/expected-errors.ts
import { isNotFound, isRedirect } from "@tanstack/react-router";

// Failures the app returns on purpose, not faults worth alerting on.
const EXPECTED = new Set(["Unauthenticated", "No active organization"]);

export function isExpectedServerFunctionError(error: unknown): boolean {
  return (
    isRedirect(error) ||
    isNotFound(error) ||
    (error instanceof Error && EXPECTED.has(error.message))
  );
}
```

## Validation

Run the seam validation from `vite-ssr.md`. Additionally trigger one server function from the browser and verify its `serverFn {name}` INTERNAL span shares a `TraceId` with the browser request and the transport's `POST /_serverFn/{name}` SERVER span, and carries `everr.server_function.transport: http`.
