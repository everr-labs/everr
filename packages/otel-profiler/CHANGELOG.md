# @everr/otel-profiler

## 0.14.0

### Patch Changes

- 0b25413: Samples from a span started under an invalid parent span, such as the no-op span of suppressed tracing, now carry that span's name as `everr.root_span.name`, and its `http.route` when the span has one. Before, these samples had neither, so they were missing from per-route views.

## 0.13.0

### Minor Changes

- f7c6638: First release. Continuous wall-time, CPU-time and heap profiling for Node.js, exported as OTLP profiles. Samples taken inside a span link to it, carry the time they were taken, and name their request with `http.route` and `everr.root_span.name`. File names are sent relative to the repository root, so they work as source links.

### Patch Changes

- 0693e57: Frames from bundled files whose names contain characters such as `[` or `]`, like `vendor+[...].mjs`, now resolve through their source maps instead of showing the bundle file.
