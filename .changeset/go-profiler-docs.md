---
"@everr/cli": patch
---

The profiles setup guidance for Go now explains how to set the endpoint and headers in code with `Endpoint`, `EndpointURL`, `Insecure`, and `Headers`, which behave like the matching OpenTelemetry Go exporter options. It also warns that the profiler holds the process's CPU profile, which blocks `/debug/pprof/profile` and other CPU profilers, and covers heap-only profiling with `DisableCPU`, the generated `service.instance.id`, and when span links on goroutines go stale.
