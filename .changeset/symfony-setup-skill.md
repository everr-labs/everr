---
"@everr/cli": patch
---

The `everr-setup-telemetry` skill can now instrument PHP apps on PHP-FPM with the official OpenTelemetry PHP extension and packages. Any PHP app gets PHP runtime metrics for the PHP Runtime dashboard, and apps without a framework also get traces named after route templates, database queries, Monolog logs, and one error per uncaught exception or fatal error. Symfony apps also get one error per failed request, console command, or Messenger message (without counting 404s or retries), Messenger jobs in the trace of the request that dispatched them, and metrics for deliveries, failures, and retries. An existing Messenger worker can also report queue depth, including the failure transport, without a separate scheduled command. Laravel apps on PHP-FPM can now trace routes, SQL queries, and queued jobs, including retries, and link reported HTTP exceptions to the request that failed.
