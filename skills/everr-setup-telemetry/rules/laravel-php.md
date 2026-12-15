# Laravel on PHP-FPM

Use the [PHP setup](php.md#extensions-and-packages) through its runtime check, then instrument Laravel. Match the application's Laravel and PHP versions to [the package requirements](https://packagist.org/packages/open-telemetry/opentelemetry-auto-laravel). Version 1.11 works with PHP 8.2+ and Laravel 10 through 13, subject to Laravel's own PHP constraints.

## HTTP, queries, logs, and errors

- Install `open-telemetry/opentelemetry-auto-laravel:^1.11`. Reuse the SDK providers and the existing log channels. Inspect existing OTLP handlers and database hooks for duplicates before adding instrumentation.
- The HTTP hook uses the framework route template for the server span. QueryWatcher emits SQL with the original placeholders. LogWatcher exports accepted Laravel log records, converting a Throwable in the exception context into exception attributes. Skip the plain PHP request span, error handler, PDO hooks, and Monolog exporter for these paths.
- Exercise two requests to the same route with different IDs. Check one server span per request, the shared route template, one SQL span per executed test query, and a trace-linked log. Check that a bound sentinel value is absent from the SQL text.
- Exercise one reported exception and an unmatched 404 separately. For each trace ID, count records in `logs` for the service and time window with `SeverityNumber >= 17` and a populated `exception.type`. Expect one and zero with default reporting. Inspect logging thresholds, `dontReport`, custom exception handlers, and duplicate exporters when the results differ.

## Async jobs

- Propagate the SDK environment to the actual worker launch process. Restart worker processes after deployment. For Redis queues managed by Horizon, use the existing Horizon process monitor and graceful termination workflow.
- Default Laravel queue hooks inject the producer context into the payload and extract it in the worker. Use an asynchronous driver and a fresh dispatch to test. Jobs opting into `TracingLinked` or `TracingIsolated` have different parentage. No Symfony stamp or extra middleware is needed.
- Dispatch one successful job, one that succeeds on its second attempt, and one that exhausts its retries. Query consumer `process %` spans by the HTTP trace ID and inspect their statuses and the job's logs. Repeat through Horizon if it is the target worker. Drain or gracefully stop a dedicated test worker for a deterministic batch flush.
- A failed attempt can generate a reported exception under the worker's command trace. Check terminal failures against the Laravel failed-job store or Horizon. Horizon backlog, throughput, and waits are separate from PHP Runtime metrics. Verify any requested OTLP queue metrics independently.
