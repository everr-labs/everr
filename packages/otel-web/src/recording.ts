// The recording entry. This stub imports the recorder chunk with rrweb when
// the instrumentation starts outside anonymized mode, so a Session that
// `sampled()` refuses, and an anonymized one, never downloads it. The chunk keeps the page in memory, aiming for the last 5
// minutes and 10 MB, and nothing leaves the page until a Clip. Refer to
// docs/specs/2026-10-22-otel-web-recording.md.

import type { Instrumentation } from "@everr/otel-web";
import type { Stream } from "./recording/recorder.js";
import { onIdentityChange } from "./state/session.js";

export type RecordingOptions = {
  maskAllText?: boolean;
  maskAllInputs?: boolean;
  blockAllMedia?: boolean;
  mask?: string[];
  unmask?: string[];
  block?: string[];
  ignore?: string[];
  maskFn?: (text: string) => string;
  /**
   * Attributes to mask in addition to the default list (`title`, `placeholder`,
   * `alt`, `label`, `aria-label`, `data-*` and the others the README names).
   * The defaults always apply. An entry ending in `*` is a prefix, as in
   * `"data-*"`. A key that the defaults keep, such as `data-state`, is masked
   * when an entry lists it.
   */
  maskAttributes?: string[];
};

export type EmitClipOptions = {
  /**
   * Starts the Clip this many milliseconds before the call, at the full
   * snapshot at or before that moment. Without it, `emitClip()` sends the whole
   * buffer (it aims for the last 5 minutes) and `startClip()` starts at the call.
   */
  last?: number;
};

export type StartClipOptions = EmitClipOptions & {
  /** Closes the Clip this many milliseconds after the call. Capped at, and by default, 60 000. */
  next?: number;
};

export type RecordingClip = {
  /** Empty for an inert Clip. */
  readonly id: string;
  /** Epoch milliseconds of the start: the call, or the full snapshot at or before `last` milliseconds before it. */
  readonly startTime: number;
  /** False before the recorder chunk loads, in an unsampled Session, after the Stream ends, or after end(). */
  isRecording(): boolean;
  /** Sends what the Clip still needs. Idempotent. */
  end(): void;
};

// The handle when capture cannot start. Callers need no branch before end().
const inertClip = ({ last }: EmitClipOptions): RecordingClip => ({
  id: "",
  startTime: Date.now() - (last ?? 0),
  isRecording: () => false,
  end() {},
});

// The recorder of this page. One recorder runs per page, also with two WebSDK
// instances. Its shutdown releases the page.
let page: { stream?: Stream } | undefined;

// The pause that the app asked for. A Stream that starts later starts paused.
let paused = false;

/** Acts on the recorder of the current page. A Clip method does nothing when no Stream buffers. */
export const recorder = {
  /** Sends the buffered history now: the last `last` milliseconds, or by default the whole buffer. */
  emitClip(options: EmitClipOptions = {}): void {
    // With next: 0 the Clip closes before clip() returns.
    page?.stream?.clip({ ...options, whole: true, next: 0 }, "manual");
  },
  /**
   * Starts a Clip that records until `end()`, `next`, or 60 seconds. Without
   * `last`, it starts at the call with a new full snapshot and sends nothing
   * from before. With `last`, the buffered part is sent before it returns.
   */
  startClip(options: StartClipOptions = {}): RecordingClip {
    return page?.stream?.clip(options, "manual") ?? inertClip(options);
  },
  /** Stops the capture until `resume()`. A call before the recorder loads holds. */
  pause(): void {
    paused = true;
    page?.stream?.pause();
  },
  resume(): void {
    paused = false;
    page?.stream?.resume();
  },
};

const loadRecorder = () => import("./recording/recorder.js");

export function recording(options: RecordingOptions = {}): Instrumentation {
  return function recording(ctx) {
    if (page) return;
    const state: { stream?: Stream } = {};
    page = state;
    // The Stream of the page load is for the Session at setup. A Stream that
    // starts later reads the Session at its first Clip: a read at the call
    // writes new ids to the store that the user refused.
    let session: string | undefined;
    // True while the mode lets a Stream run. It guards the chunk that arrives
    // after the mode changed back.
    let wanted = false;
    let chunk: ReturnType<typeof loadRecorder> | undefined;
    const begin = () => {
      wanted = true;
      (chunk ??= loadRecorder())
        .then(({ startStream }) => {
          if (page === state && wanted && !state.stream) {
            state.stream = startStream(ctx, session, options, paused);
          }
        })
        // A failed chunk load or start only means no recording. It is never an app error.
        .catch(() => {});
    };
    // A visitor id exists only outside anonymized mode.
    const ids = ctx.ids();
    if (ids.visitorId !== undefined) {
      session = ids.sessionId;
      begin();
    }
    onIdentityChange((anonymized) => {
      wanted = false;
      state.stream?.end(true);
      state.stream = undefined;
      session = undefined;
      if (!anonymized) begin();
    });
    const stopRecord = ctx.onRecord((item) => state.stream?.observe(item));
    // A hidden tab can come back: its open Clips send what they have and go
    // on. An unload ends them; a request started then may not finish.
    const stopHide = ctx.onHide((unload) =>
      unload ? state.stream?.hide() : state.stream?.flush(),
    );
    return () => {
      onIdentityChange(undefined);
      stopHide();
      stopRecord();
      state.stream?.end();
      if (page === state) page = undefined;
    };
  };
}
