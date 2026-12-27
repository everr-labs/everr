import type { SpanContext } from "@opentelemetry/api";
import { attributionAttributes } from "./attribution.js";
import type { InstrumentationContext } from "./instrumentations/runtime.js";
import { type NavigationListener, watchNavigation } from "./navigation.js";
import { createEmitter, noop, type SendEvent, type SpanTiming } from "./pipeline/emitter.js";
import { createEnvelope } from "./pipeline/envelope.js";
import { createTracer } from "./pipeline/tracer.js";
import { resolveTransport } from "./pipeline/transport.js";
import { SDK_NAME, SDK_VERSION } from "./pipeline/version.js";
import { bindEmit } from "./state/emit.js";
import { routePattern } from "./state/route.js";
import {
  createSessionContext,
  persistSession,
  sessionId,
  setAnonymized,
  visitorId,
} from "./state/session.js";
import { bindTracer } from "./tracer.js";
import type { WebSDKOptions } from "./types.js";

/**
 * The browser SDK. The constructor connects the transport, the identity, and
 * the configured instrumentations one time. There is no separate start step.
 *
 * The identity functions `identify()` and `setAnonymized()` are package functions,
 * not methods on the instance. The `captureError()` function and `logger` are
 * the same. Thus the structure of the instance does not change with the
 * options.
 */
export class WebSDK {
  /** Sends all the records that are in the batch queue. */
  flush: () => Promise<void>;
  /** Sends the records, stops all the capture, and restores the globals. */
  shutdown: () => Promise<void>;

  constructor(options: WebSDKOptions) {
    // The SDK then does nothing. A production build without a key makes no
    // emitter and no watcher. Thus the SDK cannot make a network request. The
    // identify() and setAttributes() functions continue to write their sets in
    // memory, but no code reads those sets.
    const transport = resolveTransport(options);
    if (!transport) {
      this.flush = noop;
      this.shutdown = noop;
      return;
    }

    // The caller must select the capture. Without instrumentations, the SDK
    // still connects the pipeline, the transport, and the identity. Thus
    // logger and captureError operate, but the SDK captures nothing
    // automatically. This is a correct configuration.

    // The identity contains the visitor id and the session, and the session
    // ends after 30 minutes without activity. The default mode is anonymized:
    // the SDK uses no localStorage, and it sends no visitor id and no user.*
    // key. The session id then ends with the page. In the other mode the SDK
    // keeps the ids in localStorage, and it can read them after a reload and in
    // the other tabs.
    setAnonymized(options.anonymized ?? true);

    const [rotate, current] = createSessionContext(location.href, document.referrer);

    let activeSpan: (time?: number) => SpanContext | undefined = () => undefined;
    const recordListeners = new Set<(item: SendEvent, span?: SpanTiming) => void>();
    const [emit, flush, exitFlush, emitSpan, emitNow, emitProfile] = createEmitter(
      ...transport,
      // The resource does not contain the viewport, and this is correct. The
      // viewport changes when the user changes the window size. Thus each
      // click event carries the viewport, and the resource does not hold one
      // constant value.
      {
        "service.name": options.serviceName,
        "service.namespace": "everr",
        "service.version": options.serviceVersion ?? SDK_VERSION,
        "service.instance.id": options.serviceInstanceId,
        "deployment.environment.name": options.deploymentEnvironment,
        "telemetry.distro.name": SDK_NAME,
        "telemetry.distro.version": SDK_VERSION,
        "user_agent.original": navigator.userAgent,
        "everr.screen.width": screen.width,
        "everr.screen.height": screen.height,
        "everr.timezone": Intl.DateTimeFormat().resolvedOptions().timeZone,
        "browser.language": navigator.language,
        // A browser calculates the web vitals for the first full navigation.
        // But the url.* keys in the envelope change with each SPA navigation.
        // The landing url does not change during the life of the client. Thus
        // the resource carries it, and the resource also carries the UTM
        // attribution from the query string of that url.
        "everr.landing.url": location.href,
        "everr.landing.path": location.pathname,
        ...attributionAttributes(location.search),
      },
      { name: SDK_NAME, version: SDK_VERSION },
      createEnvelope(current),
      options.beforeSend,
      (time) => activeSpan(time),
      (item, span) => {
        for (const listener of recordListeners) listener(item, span);
      },
    );
    // This is the only connection of the package functions to this pipeline.
    // logger and captureError read the emit function at each call, and
    // setAnonymized() reads the flush function.
    const unbindEmit = bindEmit(emit, flush);
    const sdkTracer = createTracer(emitSpan);
    activeSpan = (time) => sdkTracer.activeSpanContext(time);
    const unbindTracer = bindTracer(sdkTracer);

    // The instrumentations are the only sources of the capture. The SDK starts
    // them after it finds the identity, in the sequence of the array. The
    // shutdown() function below stops each of them in the opposite sequence,
    // before the pipeline disconnects.
    //
    // One context serves all the instrumentations. The ids, the route, and the
    // page read the current module data directly. The listener lists are
    // dynamic: each dispatch reads the full list. Thus a subscription from
    // each instrumentation goes into the same dispatch.
    const navigationListeners = new Set<NavigationListener>();
    const hideListeners = new Set<(unload: boolean) => void>();
    const subscribe =
      <T>(listeners: Set<T>) =>
      (listener: T) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      };
    const ctx: InstrumentationContext = {
      emit,
      emitNow,
      emitProfile,
      tracer: sdkTracer,
      ids: () => ({ visitorId: visitorId(), sessionId: sessionId() }),
      route: () => routePattern(current().url) ?? null,
      page: current,
      onNavigation: subscribe(navigationListeners),
      onHide: subscribe(hideListeners),
      onRecord: subscribe(recordListeners),
      dev: options.dev === true,
    };

    const teardowns = (options.instrumentations ?? []).map((instrumentation) =>
      instrumentation(ctx),
    );

    // The navigation watcher is part of the envelope, and it is not a signal.
    // It always operates, and thus the page context is correct for each
    // record. This is true if an instrumentation subscribes, and also if none
    // subscribes.
    const stopWatching = watchNavigation(rotate, navigationListeners);

    // The delivery at exit. The hide listeners of the instrumentations come
    // first, and thus their records are in the batch queue. Then all the
    // records in the queue go on the keepalive path.
    //
    // The SDK uses the pagehide event and the visibilitychange event with the
    // hidden state. It does not use beforeunload, because beforeunload does not
    // occur on a mobile device and it prevents the bfcache.
    const onHide = (unload: boolean) => {
      for (const listener of hideListeners) listener(unload);
      // The write of the activity of the session is on a delay. Thus the code
      // writes it now, while the page can still use the store.
      persistSession();
      exitFlush();
    };
    const onPageHide = () => onHide(true);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") onHide(false);
    };
    addEventListener("pagehide", onPageHide);
    addEventListener("visibilitychange", onVisibilityChange);

    this.flush = flush;
    this.shutdown = () => {
      removeEventListener("pagehide", onPageHide);
      removeEventListener("visibilitychange", onVisibilityChange);
      // The opposite sequence to the setup, before the pipeline disconnects.
      for (let i = teardowns.length - 1; i >= 0; i--) teardowns[i]?.();
      unbindEmit();
      unbindTracer();
      stopWatching();
      return flush();
    };
  }
}
