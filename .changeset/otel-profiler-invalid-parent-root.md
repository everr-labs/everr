---
"@everr/otel-profiler": patch
---

Samples from a span started under an invalid parent span, such as the no-op span of suppressed tracing, now carry that span's name as `everr.root_span.name`, and its `http.route` when the span has one. Before, these samples had neither, so they were missing from per-route views.
