# everr-laravel-rust

OpenTelemetry logs and errors for [Laravel Rust](https://laravel.com/rust).

Laravel exports traces when the `OTEL_*` variables set an endpoint, but its log lines stay local. This crate sends them to the same endpoint, with the same headers and service resource, so logs and traces line up. Every failure Laravel reports, whether a request, job, or command error or a caught panic, becomes an OTel exception log record:

- `exception.type`, `exception.message`, and `exception.stacktrace`: the stack Laravel recorded, from where the error was created down through your application's frames, then the error's causes. The frames in between that aren't yours, such as Laravel's middleware and the async runtime, are counted instead of listed.
- `error.fingerprint`, the error type and source location, so `card declined for order 41` and `card declined for order 43` group together.
- `ERROR` severity, or `FATAL` for a panic.
- The trace and span of the request or job that failed.

Each failure is recorded once. With [`run`](#use), the record comes from an error reporter, so it's also sent when Laravel Cloud's error monitoring takes the error and Laravel doesn't log it. Without `run`, the record comes from the line Laravel logs.

## What is exported

Every line that passes `LOG_LEVEL` (or `RUST_LOG`) is exported, except:

- Laravel's lines that quote message content (`to`, `from`, `subject`, `html`, ...), such as the `log` mailer's preview of an email. Laravel's own exporter keeps them local too.
- Dependencies' lines below `WARN`. Their warnings and errors are exported, since they carry signals such as pool timeouts and reset connections.

Laravel's own lines are exported the way Laravel exports them as span events: only the fields on Laravel's allowlist, and for a failure caused by a framework error (a database, Redis, HTTP client, or JSON error), Laravel's summary, such as `database error 22P02`, in place of the error's text and causes. That text can quote bound values, URLs, or response bodies.

Your application's own errors and log lines are exported as written, with their causes, so keep secrets and personal data out of them. A task's panic that the caller awaits with `?` is recorded once, as the panic.

The crate reads two internal parts of Laravel through `laravel-rust-core`: the error summaries, and the error Laravel builds from a panic. `laravel-rust` pins that crate to its own exact version, so both always resolve to the same copy.

## Install

```bash
cargo add everr-laravel-rust
```

Enable the `opentelemetry` feature on `laravel-rust`, which the starter app leaves off:

```toml
laravel-rust = { version = "0.7", features = ["database-postgres", "opentelemetry"] }
```

## Use

```rust
// src/app.rs
Application::configure()
    .with_logging(everr_laravel_rust::logs)
    // ...
```

```rust
// src/main.rs
fn main() -> ExitCode {
    everr_laravel_rust::run(app::configure())
}
```

`run` exports the log lines still buffered when the application stops, since Laravel has no shutdown hook for log exporters yet. It also records the panics Laravel doesn't catch, such as one in a task spawned with `tokio::spawn`, as fatal errors with the same type Laravel gives the panics it catches. They still print as before.

`run` also has Laravel record the stack of every server error and panic (`Errors::capture_backtraces`), which Laravel otherwise does only with `APP_DEBUG`. Client errors (`4xx`) never record one. A release build needs line tables for the stack to name your files and lines:

```toml
[profile.release]
debug = "line-tables-only"
```

Without them, an error's stack is only the location Laravel recorded. A panic Laravel doesn't catch also gets only its location.

If you already have a `with_logging` callback, such as for Sentry, call `everr_laravel_rust::logs(logging, config)` inside it.

## Route templates for the browser

`route_header` sends the matched route's template, such as `/users/{user}`, in an `x-everr-route` response header. [`@everr/otel-web`](https://www.npmjs.com/package/@everr/otel-web) names the browser's span for the request after it (`GET /users/{user}`) and records it as `url.template`, so browser and server spans agree. Add it to the `web` and `api` groups, which run once the route has matched:

```rust
Application::configure().with_middleware(|middleware, _| {
    middleware.web(|web| {
        web.append(everr_laravel_rust::route_header);
    });
    middleware.api(|api| {
        api.append(everr_laravel_rust::route_header);
    });
})
```

For requests from another origin, also list `x-everr-route` in `Access-Control-Expose-Headers`.

## Configure

The crate reads Laravel's OpenTelemetry config, so set the same variables you set for traces:

```ini
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<ingest-key>
OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production
```

Logs go to `<endpoint>/v1/logs`. Without an endpoint, or with an `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` that doesn't end in `/v1/traces`, the crate exports nothing. `LOG_LEVEL` (or `RUST_LOG`) sets which lines are exported, as it does for Laravel's own log channels.

## Compatibility

| everr-laravel-rust | laravel-rust | OpenTelemetry crates |
| ------------------ | ------------ | -------------------- |
| 0.1                | 0.7          | 0.33                 |

Each release supports one `laravel-rust` line. The crate reads Laravel's internals from `laravel-rust-core`, which `laravel-rust` pins to its own exact version, so a wider range could resolve to a second copy of Laravel that the app never uses.

Requires Rust 1.99, as Laravel Rust does.
