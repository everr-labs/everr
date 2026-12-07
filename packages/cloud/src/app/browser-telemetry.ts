import {
  captureError,
  errors,
  interactions,
  network,
  pageviews,
  performance,
  WebSDK,
} from "@everr/otel-web";
import { recorder, recording } from "@everr/otel-web/recording";
import { readConsent } from "@everr/app/telemetry/consent";
import { resolveBrowserTelemetryConfig } from "./browser-telemetry-config";

// The browser telemetry of Everr Cloud, which uses our own product. Cloud's
// `@composition/analytics` adapter imports this module; self-hosted builds never
// import it, because their analytics adapter is empty. The page views, the
// clicks, the web vitals, and the errors go to Everr as OTel log records. They
// use a browser service name, and that name is different from the name of the
// server in `node.ts`. Thus a query can select one of the two.
//
// The errors() instrumentation of the SDK captures the errors. It uses
// window.onerror and the unhandledrejection event. The error component of the
// router reports through the `captureError` this module exports. Each error
// record carries the same analytics envelope.
//
// The consent cookie gives the initial mode. Until the user gives consent, the
// SDK is anonymized: it uses no localStorage, it sends no visitor id, and its
// session id ends with the page. A change of the consent changes the current
// client with setAnonymized(). Refer to `@everr/app/telemetry/consent-gate`.
// This module only selects the initial mode.
//
// The session recording is analytics, so it records only with consent. Without
// consent it stays paused, and consent-gate.tsx resumes or pauses it when the
// decision changes. The recorder masks all text and inputs by default.
//
// The WebSDK does nothing on the server. Without a key, and not in the
// development mode, it makes no network request. In the development mode it
// sends the data to the local collector. The TanStack adapter gives the route
// pattern with setRouteResolver, and `getRouter()` registers the router with
// that adapter.
const browserTelemetry = resolveBrowserTelemetryConfig({
  endpoint: import.meta.env.VITE_EVERR_INGEST_ENDPOINT,
  publicKey: import.meta.env.VITE_EVERR_PUBLIC_INGEST_KEY,
});

const consented = readConsent() === "granted";
if (!consented) recorder.pause();

new WebSDK({
  anonymized: !consented,
  serviceName: "everr-dev-app-web",
  // Without it the SDK reports its own version, not the app's. Development
  // matches the server's "local-dev".
  serviceVersion:
    import.meta.env.VITE_SERVICE_VERSION || (import.meta.env.DEV ? "local-dev" : undefined),
  deploymentEnvironment: import.meta.env.MODE,
  // Pass credentials only when this build has selected a destination.
  ingestKey: browserTelemetry.ingestKey,
  endpoint: browserTelemetry.endpoint,
  dev: import.meta.env.DEV,
  // The caller must select the capture. This app uses all the built-in
  // instrumentations.
  instrumentations: [
    errors(),
    pageviews(),
    interactions(),
    performance(),
    // The request route template comes from the x-everr-route header.
    network(),
    recording(),
  ],
});

export { captureError };
