// Frames a profiler adds for time no JavaScript function accounts for. The
// Node.js names come from @datadog/pprof, `(program)` from the browser SDK.
const RUNTIME_FRAMES = new Map<string, string>([
  [
    "Non JS threads activity",
    "CPU used by the process's other threads: garbage collection helpers, the libuv thread pool and the compiler. They run alongside JavaScript, so CPU time can exceed wall time.",
  ],
  ["Garbage Collection", "Time V8 spent collecting garbage on the JavaScript thread."],
  [
    "(idle)",
    "CPU from samples taken while the JavaScript thread was idle. Each sample carries the CPU used since the previous one, so this is work that finished between samples: short tasks and event loop overhead. Hidden unless Include idle is on.",
  ],
  [
    "(program)",
    "Time the browser spent outside JavaScript during the interaction: style, layout, paint, or idle.",
  ],
]);

/** What a runtime frame measures, or undefined for an ordinary function. */
export function runtimeFrameNote(name: string): string | undefined {
  return RUNTIME_FRAMES.get(name);
}
