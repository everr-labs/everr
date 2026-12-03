---
"@everr/cli": patch
---

The profiles setup guidance for Go now explains how to set the endpoint in code with `Endpoint` (host and port) or `EndpointURL` (full URL), matching the OpenTelemetry Go exporters. It also warns that the profiler holds the process's CPU profile, which blocks `/debug/pprof/profile` and other CPU profilers, and covers heap-only profiling with `DisableCPU`, the generated `service.instance.id`, and when span links on goroutines go stale.
