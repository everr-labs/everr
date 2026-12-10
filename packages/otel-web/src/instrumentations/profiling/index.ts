import type {} from "../../dom.js";
import type { SpanTiming } from "../../pipeline/emitter.js";
import type { Instrumentation } from "../runtime.js";
import { encodeProfile } from "./otlp.js";

// Chromium clamps a smaller interval to 10 ms. The buffer then holds 10 s.
const SAMPLE_INTERVAL = 10;
const MAX_BUFFER_SIZE = 1_000;

// The profiler while it runs. Without it, the instrumentation is off: the
// browser has no Profiler, the page has no Document-Policy, or the teardown ran.
type Running = {
  current: Profiler;
  // The trace that the last rotation or harvest stopped. A window can start
  // before that stop and end after it.
  previous?: ProfilerTrace;
  // The ended slow_interaction spans that wait for the next harvest.
  windows: SpanTiming[];
};

/**
 * Profiles the main thread during the `slow_interaction` spans that the
 * `performance()` instrumentation makes, with the JS Self-Profiling API, and
 * sends each profile on the OTLP profiles signal. Each sample links to its
 * span.
 *
 * It operates only in a Chromium browser, and only when the document has the
 * `Document-Policy: js-profiling` response header. In each other condition it
 * does nothing. A profile skips `beforeSend` and the batch: it goes in its own
 * request after its span.
 *
 * The profiler runs for the whole life of the page, because the SDK knows that
 * an interaction is slow only after it. That has a cost on the CPU. Use
 * `sampled(profiling(), rate)` to profile a part of the sessions.
 */
export function profiling(): Instrumentation {
  // This function has a name, and thus sampled() gives it its own decision.
  return function profiling(ctx) {
    const Profiler = globalThis.Profiler;
    if (!Profiler) return;
    let state: Running | undefined;
    // The stopped traces, in the sequence of their stops.
    let chain = Promise.resolve();

    const open = (): Profiler | undefined => {
      try {
        const profiler = new Profiler({
          sampleInterval: SAMPLE_INTERVAL,
          maxBufferSize: MAX_BUFFER_SIZE,
        });
        // A full buffer stops the sampling. A new profiler continues it.
        profiler.addEventListener("samplebufferfull", () => {
          if (state?.current === profiler) harvest();
        });
        return profiler;
      } catch {
        // The constructor throws without the Document-Policy header.
        if (ctx.dev) console.warn("[everr] profiling() needs `Document-Policy: js-profiling`");
      }
    };

    // Starts the next profiler before it stops the current one, so that the
    // samples have no gap. Then it sends the waiting windows from the previous
    // trace and the stopped trace.
    const harvest = () => {
      const running = state;
      if (!running) return;
      const { current, windows } = running;
      running.windows = [];
      const next = open();
      if (next) running.current = next;
      else state = undefined;
      const stopped = current.stop();
      chain = chain
        .then(() => stopped)
        .then((trace) => {
          if (state !== running) return;
          const traces = running.previous ? [running.previous, trace] : [trace];
          running.previous = trace;
          const profile = windows.length && encodeProfile(windows, traces, current.sampleInterval);
          if (profile) void ctx.emitProfile(...profile);
        })
        .catch(() => {});
    };

    const first = open();
    if (!first) return;
    state = { current: first, windows: [] };

    // The span ends after its interaction settles. Thus its samples are already
    // in a trace. The spans that end in one task go in one harvest.
    const stopRecord = ctx.onRecord((item, span) => {
      if (!span || item.kind !== "span" || item.name !== "slow_interaction") return;
      if (state?.windows.push(span) === 1) {
        queueMicrotask(() => {
          if (state?.windows.length) harvest();
        });
      }
    });

    return () => {
      stopRecord();
      const running = state;
      state = undefined;
      running?.current.stop().catch(() => {});
    };
  };
}
