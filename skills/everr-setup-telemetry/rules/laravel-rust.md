# Laravel for Rust Instrumentation

Use this rule when `Cargo.toml` depends on `laravel-rust`. It replaces the setup module in `rust.md`: Laravel installs the global `tracing` subscriber and its own tracer provider, so a second subscriber or provider fails or exports twice.

## What Laravel Covers

With the `opentelemetry` feature and an endpoint, Laravel exports spans for requests, database queries and transactions, cache and Redis operations, outgoing HTTP, queued jobs, workflows, scheduled tasks, mail, and console commands. They follow the semantic conventions (`http.route`, `db.query.text`, `messaging.system`, ...). Trace context flows through W3C `traceparent`, from a request into the jobs it dispatches, and into `exec` children.

Laravel keeps log lines local and records failures only on spans. `everr-laravel-rust` adds both, so do not hand-write a log exporter or an error reporter.

## Setup

1. Enable the feature, which the starter app leaves off, and add the crate:

   ```toml
   laravel-rust = { version = "0.1", features = ["database-postgres", "opentelemetry"] }
   ```

   ```bash
   cargo add everr-laravel-rust
   ```

2. Export logs and errors, in `src/app.rs`. Inside an existing `with_logging` callback, call `everr_laravel_rust::logs(logging, config)` instead.

   ```rust
   Application::configure()
       .with_logging(everr_laravel_rust::logs)
   ```

3. Flush buffered logs on exit, and record panics Laravel doesn't catch (such as in a `tokio::spawn` task), in `src/main.rs`. Keep the call in `main`: it must install its panic hook before Laravel installs its own.

   ```rust
   fn main() -> ExitCode {
       everr_laravel_rust::run(app::configure())
   }
   ```

## Env vars

Laravel reads these from `.env`. Keep them out of `src/config` and out of committed files.

Local development or test:

```ini
OTEL_EXPORTER_OTLP_ENDPOINT=<otlp-url-from-status>
OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=local
```

Remote ingest, only for environments selected for remote export:

```ini
OTEL_EXPORTER_OTLP_ENDPOINT=<ingestEndpoint-from-cloud-status>
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<ingest-key>
OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production
```

- Use the base endpoint. Laravel appends `/v1/traces` and the crate `/v1/logs`. A custom `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` that doesn't end in `/v1/traces` turns log export off.
- `service.name` defaults to `APP_NAME`. Set `OTEL_SERVICE_NAME` when `APP_NAME` is not a stable service identity, such as the starter's `Laravel`.
- `LOG_LEVEL` (or `RUST_LOG`) also sets which lines are exported.
- The test helper in `src/testing.rs` sets `OTEL_SDK_DISABLED=true`. Keep it, so tests export nothing.

## Custom Spans And Logs

- Add spans with `#[tracing::instrument(skip_all, fields(order.id = %order.id))]` or `tracing::info_span!(...)`. Laravel's layer exports them.
- Log with `tracing::info!` and friends, using an operation-oriented message such as `order.charge.failed`. Lines inside a request or job carry its trace. The crate exports the application's lines as written, so redact them per [Sensitive data](sensitive-data.md). Laravel's lines that quote mail or SMS content, dependencies' lines below `WARN`, and SQLx statement lines stay local by design: do not add a layer to export them.
- Return errors with `?` or report them with `laravel::report(error)`. The crate turns Laravel's report into the exception record, so do not log the same error again. A framework error (database, Redis, HTTP client, JSON) is exported as Laravel's summary, not its text, even when wrapped with `.context(...)`. To keep safe detail, log it yourself with `tracing` at the failure site.
- Spawn with `laravel::task::spawn`, not `tokio::spawn`, so the work stays in the request's trace.

## Validation

Exercise a route that queries the database, a route that fails, and a queued job (`laravel dev` runs a worker). Then check, with the [Validation](validation.md) queries:

- `traces`: a `Server` span named `GET /route/{param}` with database child spans, and a `Consumer` span for the job in the same trace.
- `logs`: application lines with a `TraceId`, and one record per failure with `exception.type` and `error.fingerprint`.

Stop the server with Ctrl+C before querying a short run, so `run` flushes the last log lines.
