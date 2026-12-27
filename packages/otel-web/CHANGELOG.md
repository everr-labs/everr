# @everr/otel-web

## 0.14.0

### Minor Changes

- 736d1c0: Session recording now runs only outside anonymized mode. `setAnonymized(false)` starts it, and `setAnonymized(true)` stops it and drops what it recorded. You no longer need `recorder.pause()` to wait for consent. If you recorded in anonymized mode before, recording now starts only after `setAnonymized(false)`.

### Patch Changes

- 08e519d: A record that has no route in `everr.route.pattern` when it's captured now gets one when it's sent, from the page it belongs to. You can start the `WebSDK` before your router exists, and the first page view of each visit still carries its route. A resolver that learns a page's pattern late (Inertia with `encryptHistory`, for example) now routes that page's page view too. Request spans captured before your resolver exists also get their page's route.

  A `beforeSend` hook doesn't see the route on these records, because it's added after the hook runs. Set `everr.route.pattern` to `null` in the hook to keep it off.

- 35157e4: The INP vital now includes interactions that the browser reported just before the page became hidden. Such an interaction was left out of the INP, and its `slow_interaction` span missed the exit flush.
- 7c5e40a: A burst of slow interactions that ends on the same paint now sends one `slow_interaction` span instead of one per interaction. The span is the longest interaction of the paint, and `everr.browser.interaction.count` says how many slow interactions ended there. Fast key bursts on Chrome for Windows used to send dozens of identical spans for one slow frame.
  - @everr/otel-errors@0.14.0

## 0.13.0

### Minor Changes

- 0cad609: Add session recording on the `@everr/otel-web/recording` subpath. `recording()` keeps the page in memory with rrweb, aiming for the last 5 minutes and 10 MB, loaded as a separate chunk for sampled Sessions only. Nothing is sent until a Clip is emitted, automatically on an error, a 5xx response, or a request that gets no response, or with `recorder.emitClip()` and `recorder.startClip()`. Text, inputs, media, and sensitive attributes are masked by default. Recordings leave as `everr.browser.recording.segment` logs and add nothing to traces: each Segment says that the Stream is complete from the start of its run of overlapping Clips through the time the Segment was sent, and the first Segment of a Clip carries its id and trigger. A Clip always ends with a Segment, but a page unload sends nothing, so the last seconds before it can be missing. `clearIdentity()` ends the recording Stream and starts a new one, so no recording joins the ids from before the call to the ids after it.

### Patch Changes

- @everr/otel-errors@0.13.0

## 0.12.0

### Patch Changes

- fe4c28d: Replace the `persistence` option with `anonymized`, which is `true` by default.

  While `anonymized` is `true`, the SDK reads, writes and removes nothing in localStorage, sets no cookie, sends no `everr.visitor.id`, sends no `user.*` key from `identify()`, and sends a random `session.id` that lives in JS memory only and ends with the page. It does not change the resource attributes (user agent, screen size, time zone, language, landing URL), and it does not remove what you add through `setAttributes()`, per-record attributes or `beforeSend`. You decide whether your data needs a consent banner. With `anonymized: false`, the SDK keeps the visitor id and the session in localStorage and sends the `user.*` keys, as before.

  `setAnonymized(next)` changes the mode on the live client. Leaving the mode keeps the current `session.id`, adds the visitor id and sends the user from an earlier `identify()`. Entering the mode sends the queued records, removes the stored ids and starts a new `session.id`. `clearIdentity()` forgets the user and the ids, and never changes the mode.

  Migration:

  - `persistence: "memory"` becomes nothing (the default) or `anonymized: true`. It now also drops the visitor id and the `user.*` keys.
  - `persistence: "localStorage"`, or no `persistence` option, becomes `anonymized: false`. The default changed: with no option, the SDK is now anonymized.
  - `setPersistence("localStorage")` becomes `setAnonymized(false)`, and `setPersistence("memory")` becomes `setAnonymized(true)`.
  - `revoke()` becomes `setAnonymized(true)`, which removes the stored ids and stops sending the user. It no longer needs `clearIdentity()` before it. Call `clearIdentity()` on logout to forget the user.
  - The ids that an earlier version stored stay in localStorage while the SDK is anonymized. The SDK does not read them or send them, and `setAnonymized(true)` on a client that is already anonymized does not remove them. A later `setAnonymized(false)` uses the stored visitor id again. To remove the ids, delete the `everr.visitor.id` and `everr.session` keys.
  - The `Persistence` type is removed.
  - In a custom instrumentation, `ctx.ids().visitorId` is `undefined` while the SDK is anonymized.

  The built-in Product analytics dashboard counts a session without a visitor id as one visitor.

- 2aef930: The network instrumentation no longer logs "Refused to get unsafe header \"x-everr-route\"" in the browser console for XHR requests to other origins, such as third-party services. A cross-origin API that exposes the header with `Access-Control-Expose-Headers` still reports its route.
  - @everr/otel-errors@0.12.0

## 0.11.0

### Patch Changes

- 38a0459: The INP vital and its `slow_interaction` span now carry the page view where the input happened. Before, they carried the page that was current when the SDK sent them, which could be a page that the app navigated to later.
  - @everr/otel-errors@0.11.0

## 0.4.0

### Minor Changes

- f92ee50: Remove `pageLoad()`, rage clicks, form change events, click coordinates, and scroll depth.

  `pageLoad()` no longer emits a load root, asset spans, or long-animation-frame spans. A browser request span is its own trace. LCP and TTFB attribution still describe why a load was slow.

  `interactions()` no longer emits `everr.browser.interaction.rage_click` or `everr.browser.interaction.change`. Clicks no longer carry `everr.browser.click.x` or `everr.browser.click.y`.

  `everr.browser.page_leave` no longer carries `everr.scroll.depth`. It still carries `everr.page_view.duration`.

- 1c44039: Record span status, links, array attributes, and standard timestamps on browser spans.

  `setStatus` follows OK over ERROR over UNSET, and the status message is kept only for ERROR. `beforeSend` spans carry `status` and `links` in place of `error`. Attribute values may be arrays on logs and spans.

  `startTime` and `end()` accept an HrTime, a Date, or epoch milliseconds. A fractional millisecond rounds to the nearest millisecond. `root: true` starts a new trace. `startSpan` without a kind is INTERNAL. `network()` still emits CLIENT spans.

  `addEvent` and `recordException` record nothing.

  A browser log emitted during `startActiveSpan`, until `end()`, carries that span's trace id, span id, and trace flags. A log with its own timestamp joins only a span that was already active at that timestamp.

## 0.3.3

### Patch Changes

- Updated dependencies [5da5dff]
- Updated dependencies [99c4eb4]
- Updated dependencies [726e757]
  - @everr/otel-errors@0.2.0

## 0.3.2

### Patch Changes

- 21b3838: Capture fetch before SDK initialization so OTLP exports do not create network spans when an earlier SDK instance has already instrumented fetch.
- 2ecad0b: Capture XMLHttpRequest calls in network() with client spans, trace propagation, route naming, and sanitized URLs. Handle request reuse, synchronous requests, failures, cancellation, and cleanup on shutdown without adding dependencies.

## 0.3.1

### Patch Changes

- bf3cdea: Export `tracer` alongside `logger` to capture custom interaction segments with `startSpan()` and `startActiveSpan()`. Browser segments use the existing telemetry pipeline, default to INTERNAL spans, and share active parents with built-in instrumentation. Active browser spans remain active until `end()`, including across awaited work; overlapping work joins the most recently active span.

  The browser export follows SDK replacement and returns non-recording spans before initialization or after shutdown. The server export uses the application's registered OpenTelemetry provider and context manager.

- 34eb270: Fix the development fallback endpoint to use the local collector on port 54418 instead of 54318 when no endpoint or ingest key is configured.

## 0.3.0

### Minor Changes

- bbbf091: `tracer.startActiveSpan()` now makes its span active until `end()`, not only for the synchronous call, because the SDK has no context manager; `startSpan()` parents to the active span. A custom instrumentation that calls `ctx.tracer.startSpan()` during the first load therefore gets a parent.

  `pageLoad()` emits one `pageLoad` root span per first load, from the document time origin to LCP (the `load` event end in a browser without LCP), and keeps it active. Every SDK span that starts in that interval is its child, including the `network()` request spans (whose `traceparent` then carries the root's trace id, so the server spans join the same trace) and `slow_interaction`. After the root ends, spans are their own traces as before. The root also ends when the page becomes hidden, so a short visit still ships a complete trace, and its `everr.browser.page_load.end` attribute says what ended it: `lcp`, `load`, `hidden`, or `ceiling`.

  The asset spans are named `pageLoad.asset.<initiator_type>` (for example `pageLoad.asset.script`) instead of `GET asset:<initiator_type> <url>`, so the name is stable across deployments; the resource URL stays in `url.full`. `long_animation_frame` is renamed `pageLoad.long_animation_frame`. The recording window (load + `settleMs`, or `ceilingMs`) is unchanged.

  `InstrumentationContext` gains `onHide(listener)`: the SDK calls the listener at `pagehide` and at the hidden state, before its exit flush.

## 0.2.0

### Minor Changes

- 3dd9174: First public release, plus a host-owned transport.

  `init({ send })` hands each OTLP/JSON payload to the host instead of posting it, for apps that proxy their own telemetry (a Tauri or Electron renderer, a service worker, a test harness):

  ```ts
  init({ send: (signal, body) => invoke("proxy_otlp", { signal, body }) });
  ```

  With `send` set, `ingestKey`, `endpoint`, and `dev` are unused and the SDK issues no request of its own. Delivery stays best-effort: a throwing or rejecting `send` is swallowed exactly as a failed fetch is, and returning a promise makes `flush()` await it. The keepalive byte budget is a fetch constraint, so the exit flush ships the whole batch rather than truncating it.

  Also adds `serviceInstanceId`, which sets the `service.instance.id` resource attribute (omitted when unset).

  The server entry now consumes `@everr/otel-errors/core` in place of `@everr/auto-otel-errors/browser`.

### Patch Changes

- Updated dependencies [adfe27a]
  - @everr/otel-errors@0.1.0

## Unreleased

### Fixes

- Events now carry the time they occurred instead of the later reporting time. `InstrumentationContext.emit` and the tracer accept epoch milliseconds. The exported `epoch()` helper converts standard browser timestamps at their capture site. Web vitals and user interactions use their browser performance or DOM event timestamps. Logs and traces are ordered by occurrence time within each payload.

### Breaking: capture is opt-in only

`init` now wires pipeline, transport, and identity and captures nothing by
itself. Every capture source is a plugin, composed explicitly:

```ts
import { errors, init, interactions, network, pageviews, performance } from "@everr/otel-web";

init({
  serviceName: "my-app",
  ingestKey: "...",
  // Yesterday's zero-config capture, spelled out:
  plugins: [errors(), pageviews(), interactions(), performance(), network()],
});
```

- A plugin is now its setup function: `type Plugin = (ctx: PluginContext) =>
  (() => void) | void`. The `{ name, setup }` object shape is gone.
- `disable` and the `CaptureSignal` type are removed. Disabling a signal is
  now leaving its plugin out: `disable: ["interactions"]` becomes a plugin
  list without `interactions()`.
- Top-level `tracePropagationTargets` moved to the network plugin:
  `network({ tracePropagationTargets: [...] })`.
- Slow interactions (`everr.browser.slow_interaction`) are emitted by
  `performance()` (with the web vitals they share an observer with), not by
  `interactions()`.
- `errors(opts?)` owns the global unhandled-error and unhandled-rejection
  handlers and gains declarative filters: `ignore` (matched against the
  error message) and `denyUrls` (matched against the reporting script URL).
  Strings substring-match, RegExps test. The filters gate every error path,
  including manual `captureError`.
- The `everr.interaction.load_state` attribute is no longer emitted on slow
  interaction records or the INP vital.
- The base retains `logger`, `captureError`, `identify`, `revoke`,
  `setAttributes`, `setRouteResolver`; all keep working with no plugins.
- The package ships ESM with `sideEffects: false` and one module per plugin
  factory, so unimported factories contribute zero bytes.
- The server entry is unchanged: it accepts and ignores `plugins`, and
  exports inert versions of the five factories for shared code.
