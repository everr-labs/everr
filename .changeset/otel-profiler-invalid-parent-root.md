---
"@everr/otel-profiler": patch
---

Samples from a span started under an invalid parent span, such as the no-op span of suppressed tracing, now carry that span's `everr.root_span.name` and `http.route`. The SDK starts a new trace there, and the profiler now treats the span as the root of that trace.
