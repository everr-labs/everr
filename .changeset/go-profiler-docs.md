---
"@everr/cli": patch
---

The profiles setup guidance for Go now lists the standard OTLP exporter variables the profiler reads and how `EndpointURL`, `Headers`, and `HTTPClient` override them. It also warns that the profiler holds the process's CPU profile, which blocks `/debug/pprof/profile` and other CPU profilers, and covers heap-only profiling with `DisableCPU`, the generated `service.instance.id`, and when span links on goroutines go stale.
