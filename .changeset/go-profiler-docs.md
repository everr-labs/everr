---
"@everr/cli": patch
---

The profiles setup guidance for Go now lists the standard OTLP exporter variables the profiler reads, and explains the `Config` fields that behave like the matching OpenTelemetry Go exporter options, from `Endpoint` and `Headers` to `Timeout`, `Compression`, and `TLSClientConfig`. It also warns that the profiler holds the process's CPU profile, which blocks `/debug/pprof/profile` and other CPU profilers, and covers heap-only profiling with `DisableCPU`, the generated `service.instance.id`, and when span links on goroutines go stale.
