---
"@everr/otel-web": minor
---

New `profiling()` instrumentation: in Chromium, it records where the main thread spent its time during each slow interaction from `performance()` and sends it as a profile linked to that `slow_interaction` span. It is opt-in and needs the `Document-Policy: js-profiling` response header on your pages; without it, or in other browsers, it does nothing. The profiler runs for the whole page life, so wrap it in `sampled(profiling(), rate)` to profile a fraction of sessions. Each frame keeps its script URL, line, and column, including in minified code. A host `send` function now also receives the `"profiles"` signal when `profiling()` is on.
