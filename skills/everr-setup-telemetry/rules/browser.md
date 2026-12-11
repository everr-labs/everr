# Browser Instrumentation

Use this rule for web apps that send OpenTelemetry directly from the browser: SPAs, websites, and any frontend that is not wrapped in Electron or Tauri. Wrapped frontends proxy through their backend process instead; use `electron.md` or `tauri.md` for those.

## Key Model

If remote browser telemetry is selected and no public key exists, tell the user to open `/api-keys` under the app `url` from [Remote setup](../references/remote-setup.md) and select **New public key**. Add every origin the app is served from, one per line (`scheme://host` with an optional port, no paths). Include the development origin when testing remote export locally. Do not invent, print, or commit key values.

To allow third-level domains such as `https://preview-123.example.com`, use `https://*.example.com` or its shorthand `*.example.com`. The wildcard matches exactly one DNS label, with the same scheme and port. Use **Edit origins** on an existing public key's row to update its allowlist and keep the same key. Changes usually take effect within 30 seconds.

## Endpoint And Gating

- Local destination: export to the local collector URL from `everr local status`. It accepts browser OTLP with no key and no origin setup.
- Remote destination: export to the discovered `ingestEndpoint` with `Authorization: Bearer <public-key>`, including development runs when remote export is selected. Keep the app's actual environment metadata.
- Persist the resolved endpoint in a client build-time variable, such as `VITE_EVERR_INGEST_ENDPOINT` in Vite. Inject the public key separately, for example `VITE_EVERR_PUBLIC_INGEST_KEY`. The example below stays disabled when no endpoint is configured.
- Configure only the requested environments. Local-only setup needs no public key and preserves existing production export configuration. Gate the local endpoint to development builds.
- No SSR guard is needed: `@everr/otel-web`'s WebSDK resolves a server entry under the `node` export condition and is inert there.

## Setup

```bash
npm install @everr/otel-web
```

```ts
// src/telemetry.ts, imported once before the app renders
import { errors, interactions, network, pageviews, performance, WebSDK } from "@everr/otel-web";

const endpoint = import.meta.env.VITE_EVERR_INGEST_ENDPOINT;
if (endpoint) {
  new WebSDK({
    endpoint,
    serviceName: "<browser-service-name>",
    serviceVersion: "<version>",
    deploymentEnvironment: import.meta.env.MODE,
    // Remote export uses a public origin-bound key; local export is keyless.
    ingestKey: import.meta.env.VITE_EVERR_PUBLIC_INGEST_KEY,
    dev: import.meta.env.DEV,
    // Capture is opt-in. errors() owns the window error/unhandledrejection
    // handlers; never register your own alongside it, that double-captures.
    instrumentations: [errors(), pageviews(), interactions(), performance(), network()],
  });
}
```

Batches flush on a timer and on page hide, over `fetch` with `keepalive`.

For React render errors, add the error boundary at the root:

```tsx
import { ErrorBoundary } from "@everr/otel-web/react";

<ErrorBoundary fallback={<Oops />}>{children}</ErrorBoundary>;
```

Manual capture rides the same pipeline: `captureError(error, attributes)`, `logger.info(message, attributes)`, `identify(userId, traits)`, `setAttributes({ ... })`.

Error tracking hint: `errors()` plus the `ErrorBoundary` is the whole browser story; each error must be recorded exactly once, so throw a synthetic error and check the collector shows one record, not two (a hand-rolled `window` listener next to `errors()` is the usual double).

Choose a browser `service.name` distinct from the server's, per `resources.md`, so the two sides stay separable in queries.

### Identity And Consent

`anonymized` is `true` by default. While it is `true` the SDK reads, writes and removes nothing in localStorage, sets no cookie, sends no `everr.visitor.id`, sends no `user.*` key from `identify()`, and sends a random `session.id` that lives in JS memory only and ends with the page. It does not change the resource attributes (user agent, screen size, time zone, language, landing URL), and it does not remove what the app adds through `setAttributes()`, per-record attributes or `beforeSend`. The app decides whether its data needs a consent banner.

`anonymized: false` keeps a random visitor id and 30-minute-inactivity sessions in localStorage across reloads and tabs, and sends `user.*` from `identify()`. A consent-gated app boots anonymized and calls `setAnonymized(false)` once consent is granted, and `setAnonymized(true)` when it is withdrawn. `clearIdentity()` is the logout call: it forgets the user and the ids and never changes the mode.

### When The App Already Runs An OTel SDK

If the page already has a `LoggerProvider` for other reasons, keep it and let `@everr/otel-web` run its own pipeline alongside; they do not conflict. Do not hand-roll `window` error listeners to feed the existing provider, and do not add `@everr/otel-errors`: that package is Node-only.

### Source Maps For Remote Builds

Production error stacks and profile frames are minified. When remote export is selected, add a source map upload after each production build, where it runs (CI or the deploy script):

1. Emit maps beside the bundles without exposing them: Vite `build: { sourcemap: "hidden" }`, webpack `devtool: "hidden-source-map"`, esbuild `--sourcemap=external`.
2. Set `serviceVersion` from a build-time value that changes per build, such as the commit SHA (`VITE_RELEASE`).
3. Upload with the same service name and version:

   ```bash
   everr sourcemaps upload dist --service <browser-service-name> --version "$VITE_RELEASE"
   ```

   In CI it needs `EVERR_API_KEY` (an API key with the **Manage as code** capability, from the user) and `EVERR_API_URL`. Add `--url-prefix /static/` when the build is served under a path.

4. Optionally delete the maps after the upload: `find dist -name '*.map' -delete`.

`--version` must equal `serviceVersion`, or no map is used. Without `serviceVersion`, the SDK reports its own version. Skip this step for local-only setups.

## Validation

- Trigger the instrumented path in a real browser, then follow [Validation](validation.md) using the query command for the selected destination, filtered by the browser `ServiceName`, environment, fresh time window, and marker when available.
- A request from an origin missing from the key's allowlist returns 401 and the SDK drops the batch silently. When remote rows are missing, check the page's origin against the key's allowlist before touching the code.
