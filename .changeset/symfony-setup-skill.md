---
"@everr/cli": patch
---

The `everr-setup-telemetry` skill can now instrument Symfony apps on PHP-FPM with the official OpenTelemetry PHP extension and packages. It sends traces named after route templates, Monolog logs, one error per failed request, console command, or Messenger message (without counting 404s or retries), Messenger jobs in the trace of the request that dispatched them, metrics for consumed, failed, retried, and queued messages, and PHP runtime metrics for the PHP Runtime dashboard.
