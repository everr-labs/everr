---
"@everr/cli": patch
---

The `everr-setup-telemetry` skill now sets up Laravel Go apps. It adds the new `everrlaravel` Go module, which sends Laravel's traces and logs to Everr, turns every failed request, job, command, background task, or panic into an error grouped by where it happened, and sends CPU and heap profiles linked to the requests and jobs that ran. For apps with browser telemetry, it also sends each response's route template to the browser, so browser requests and pages carry the same route names as the server.
