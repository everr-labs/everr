import { errors, interactions, network, pageviews, performance, WebSDK } from "@everr/otel-web";
import { recorder, recording } from "@everr/otel-web/recording";
import { readConsent } from "#app/telemetry/consent.ts";
import { resolveBrowserTelemetryConfig } from "./config";

// The browser telemetry of the web app, and this app uses our own product. The
// page views, the clicks, the web vitals, and the errors go to Everr
// as OTel log records. They use a browser service name, and that name is
// different from the name of the server in `node.ts`. Thus a query can select
// one of the two.
//
// The errors() instrumentation of the SDK captures the errors. It uses
// window.onerror and the unhandledrejection event. The error component of the
// router reports through `captureError`. Each error record carries the same
// analytics envelope.
//
// The consent cookie gives the initial mode. Until the user gives consent, the
// SDK is anonymized: it uses no localStorage, it sends no visitor id, and its
// session id ends with the page. A change of the consent changes the current
// client with setAnonymized(). Refer to telemetry/consent-gate.tsx. This module
// only selects the initial mode.
//
// The session recording is analytics, so it records only with consent. Without
// consent it stays paused, and consent-gate.tsx resumes or pauses it when the
// decision changes. The recorder masks all text and inputs by default.
//
// Without a key, and not in the development mode, the WebSDK makes no network
// request. In the development mode it sends the data to the local collector.
//
// `registerRouter()` in route-pattern.ts starts it after it registers the page
// resolver: the constructor emits the initial page view synchronously, and that
// page view takes its `everr.route.pattern` from the resolver.
let started = false;

export function startBrowserTelemetry(): void {
  // getRouter() also runs on the server, once per request.
  if (started || typeof window === "undefined") return;
  started = true;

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
}
