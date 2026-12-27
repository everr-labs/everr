# Blood

Provide `everr.Live` in `main` to send logs, traces, metrics, and errors from a [Blood](https://blood-lang.org) program over OTLP/HTTP.

The `everr` package targets Blood `0.0.25`. Blood is pre-alpha and changes between releases, so pin that version with `blood toolchain use 0.0.25`.

## Install

Add the package and lock dependencies:

```bash
blood pkg add github:everr-labs/everr-blood@v0.13.1 --name everr
```

`blood pkg add` changes nothing on its first run. It prints `Dep` and `Grant` lines because Blood requires each program to approve what its dependencies access. Paste them into `deps` and `grants` in `package.blood` (in a workspace, `grants` go in `workspace.blood`), then run `blood pkg lock`.

To upgrade, change `tag` in `package.blood` and run `blood pkg lock`.

## Setup

Provide `everr.Live(everr.Config.from_env("checkout-api"))` after `std.sys.Host` and `std.tasks.PoolTasks` in `main`.

```blood
fn app() needs { std.Log } {
    std.Log.info("ready")
}

pub fn main() needs { std.Log, std.sys.Env, std.sys.Stdio, std.sys.Threads } {
    provide { std.sys.Host, std.tasks.PoolTasks, everr.Live(everr.Config.from_env("checkout-api")) } {
        app()
    }
}
```

- `main` declares `needs { std.Log, std.sys.Env, std.sys.Stdio, std.sys.Threads }`. Blood evaluates `Config.from_env` before the `provide` begins (needing `Env` and `Stdio`), and `everr.Live` needs `Threads` for its export thread. It also wraps a `std.Log`, which Blood fills in only when `main` lists it.
- `app` and the functions it calls declare `needs { std.Log }`. They do not depend on `everr`.
- Nothing in `everr` fails. When the `provide` block returns or fails, `everr.Live` flushes remaining telemetry before returning.
- To also print logs, put `log.Stderr(log.Stderr.Config {})` before `everr.Live(...)` in the same `provide` block. Move a sink that comes after it: there, `log.Stderr` limits the program to 1,024 open spans, and `log.Filter` drops spans too.
- `Config.min_level` (default `.Info`) is the least severe log to send. Spans at `.Info` and above are always recorded, whatever it is.

## Auto-instrumentation

Add one wrapper layer after each library the program uses, after `everr.Live` in the same `provide` block.

- `everr.HttpServer` wraps `http.App` (spans and `http.server.request.duration`)
- `everr.HttpClient` wraps `http.Client` (spans and `http.client.request.duration`)
- `everr.Sql` wraps `sql.Db` (spans only)

```blood
// With `Notes` derived via `@derive(http.Api)` and `NotesDb` implementing `Notes`:
pub fn main() needs { std.Log, std.sys.Env, std.sys.Stdio, std.sys.Threads, std.sys.Signals } fails { sql.Error, std.sys.IoError, http.RouteConflict } {
    let signals = std.sys.Signals.open([.Int, .Term])?
    defer signals.close() ?? ()
    provide {
        std.sys.Host, std.tasks.PoolTasks, everr.Live(everr.Config.from_env("notes-api")),
        http.DnsLookup, http.Client.Live, everr.HttpClient,
        sql.sqlite.Open("app.db", .{}), everr.Sql,
        NotesDb, Notes.Http.App, everr.HttpServer,
    } {
        let listener = http.listen(8080)?
        defer { std.sys.Net.close(move listener) ?? () }
        http.serve_on_signals(listener, signals, http.ServeOptions {}, { _ => .Continue })?
    }
}
```

- End servers with `http.serve_on_signals`, so that `SIGTERM` lets `main` return and `everr.Live` send what is left. `http.serve` never returns.
- Open the signals before the `provide` block, also in a program that already opened them inside it. On Linux, signals opened after `everr.Live` don't reach the server: `SIGTERM` ends the program at once, in the middle of requests.
- Blood resolves services at compile time, so leave out layers for libraries the program does not provide.
- `everr.HttpServer` continues a trace from `traceparent`, and `everr.HttpClient` sends it. Logs and spans in a handler land inside the request span. When export is off, the layers pass calls through and send no `traceparent`.
- A trace whose incoming `traceparent` has the sampled flag off is not exported. Its logs are still exported, and outgoing requests forward `traceparent` with the flag off.
- Status is `Error` for a server 5xx (not 4xx), a client 4xx, 5xx, or non-cancelled error, and a failed SQL statement. A 5xx does not create an entry under Errors. Call `everr.error` where the failure is handled.
- Put `everr.HttpClient` before `http.Client.Redirects` and `http.Client.Retry` so each attempt gets its own span and duration.
- Put `everr.Sql` before `sql.ReadOnly` and `sql.QueryBudget`. After them, savepoints fail or count against the budget.
- `http.Client.execute_all` creates one span for the batch and no duration metric. Each request still sends `traceparent`.
- Query strings, URL user info, fragments, bodies, SQL parameter values, and SQL text without parameters are never recorded. Duration metrics exclude paths and full URLs. URL paths and literals next to SQL parameters are recorded on spans.
- Servers written on `http.Exchange` or `serve_handler`, and the `redis`, `grpc`, and `kv` packages, are not covered. Write those spans with `std.Log.with_span`.

Do not also write manual spans for what a wrapper traces, or each request or query appears twice.

## Environment

| Variable                      | Value                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `<otlp-url-from-status>` or `<ingestEndpoint-from-cloud-status>`. Unset turns export off. |
| `EVERR_INGEST_KEY`            | Ingest key for remote export. Sent as `Authorization: Bearer <key>`.                      |
| `OTEL_RESOURCE_ATTRIBUTES`    | `deployment.environment.name=production,service.version=<version>`                        |

- Use `https` outside the local machine or a private network, because the ingest key travels in a header.
- `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_METRIC_EXPORT_INTERVAL`, and `OTEL_SDK_DISABLED` follow the OpenTelemetry specification. If `OTEL_EXPORTER_OTLP_HEADERS` sets `Authorization`, `EVERR_INGEST_KEY` does not override it.
- To set the endpoint in code, assign `config.endpoint` on the result of `everr.Config.from_env`. The other variables still apply.
- A malformed `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, or `EVERR_INGEST_KEY` prints `everr: export is off: <reason>` without its value and turns export off. A malformed `OTEL_RESOURCE_ATTRIBUTES` or `OTEL_METRIC_EXPORT_INTERVAL` prints `everr: ignored <variable>, which <reason>` and leaves export on.
- If several copies of a service run at once, give each a unique `service.instance.id` in `OTEL_RESOURCE_ATTRIBUTES` so their metrics stay separate.

## Spans and logs

Use `std.Log` for jobs, business steps, and what the wrapper layers do not cover. A log inside a span carries its trace and span IDs.

```blood
@derive(Copy, Show)
enum PayError { Declined { code: u64 } }

fn charge(order: u64) needs { std.Log } fails { PayError } {
    std.Log.with_span("charge order") {
        if order == 13 { fail PayError.Declined { code: 51 } }
        std.Log.info("payment accepted", [.Uint("app.order.id", order)])
    }?
}
```

- `with_span` sets span status to `Error` when its block fails.
- `otel.kind` (`server`, `client`, `producer`, `consumer`, or `internal`) sets span kind, and `otel.status_description` sets the status message of a span whose status is `Error`. Neither is sent as an attribute.
- To continue a caller's trace manually, pass `std.log.SpanContext.parse_traceparent(header)` as the parent to `std.Log.span_at` and close the span with `end` or `end_with`.
- A forked task does not inherit the active span. Pass the parent's `Span.context()` to `std.Log.span_at`.

## Errors

Call `everr.error` once where a failure is handled, inside the span of the operation that needed it.

```blood
// With `charge` defined above:
fn handle_order(order: u64) needs { std.Log } {
    try { charge(order)? } catch { e => everr.error("order.charge.failed", e, [.Uint("app.order.id", order)]) }
}
```

`everr.error` sends an Error log with `exception.message` set to the formatted error and `exception.type` set to its leading type name (such as `PayError.Declined`) when `Show` starts with one. For other errors, such as `http.ClientError`, pass your own `exception.type` field. A derived `Show` prints every field, so write `Show` by hand for error types that hold secrets or user input. See [Sensitive data](sensitive-data.md).

Blood has no hook for runtime traps (failed assertions, overflow, out-of-bounds access). A trap ends the process without reporting an error.

## Metrics

Call `everr.count`, `everr.gauge`, and `everr.observe` by name from code that declares `needs { everr.Metrics }`.

```blood
fn record_metrics() needs { everr.Metrics } {
    everr.count("app.orders", 1, [.Str("app.order.outcome", "paid")])
    everr.gauge("app.queue.depth", 4.0, "{job}")
    everr.observe("app.job.duration", 0.12, "s")
}
```

- `everr.Metrics` defaults to `everr.Metrics.Null` (which drops measurements), so tests do not need to provide it.
- `everr.count` uses unit `1` and defaults to `n = 1`. `everr.gauge` defaults to unit `1`. `everr.observe` requires a UCUM unit and ignores negative values, `NaN`, and infinity.
- Histogram buckets are OpenTelemetry's: from 5 ms to 10 s when `unit` is `s`, and from 0 to 10,000 otherwise.
- Don't start a metric name with `everr.`. Everr reserves that prefix and drops those metrics without an error.
- Each metric keeps up to 2,000 combinations of attribute values. Later ones add up in one series with `otel.metric.overflow=true`.
- Metrics export every 60 s by default (`OTEL_METRIC_EXPORT_INTERVAL`, or `Config.metrics_ms`, with `0` for as often as logs and spans) and once more on exit. Follow [Metrics](metrics.md) for names, units, and cardinality.

## Limits

- While a collector is down, each batch of logs or spans is retried for up to 5 minutes and the rest waits, up to `Config.buffer` (65,536) logs and as many spans. When full, new records are dropped. Metrics aren't retried: the next export sends their current values.
- Export requests time out after 10 s and retry. A collector that takes over 10 s to answer can store a batch twice.
- Exit waits up to `Config.shutdown_ms` (2 s) for the last export. Logs, traces, and metrics share that time, so raise it for a collector that takes longer than half a second to answer. A killed or trapped process loses about the last second of logs and spans and up to a minute of metric updates.
- Blood's TLS is unaudited. To keep it off the network, export over local HTTP to an OpenTelemetry Collector on the same host and forward from there to Everr.

## Troubleshooting

Check stderr for `everr:` lines:

- `everr: export is off: <reason>` when a setting cannot be used or the export thread cannot start.
- `everr: ignored <variable>, which <reason>` when an optional variable is malformed.
- `everr: export is failing: <reason>` once when export starts to fail during the run.
- `everr: lost <n> records: <reason>` (or `1 record`) at exit if any records were dropped or undelivered.

| Symptom                                       | Check                                                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Nothing arrives, no error                     | `OTEL_EXPORTER_OTLP_ENDPOINT` is set, `OTEL_SDK_DISABLED` is not `true`, and `everr.Live` is provided |
| `everr: export is off: ...`                   | Fix the named environment variable or `Config` field                                                  |
| `SIGTERM` ends the program with exit code 143 | The signals are opened before `everr.Live`                                                            |
| `HTTP 401`                                    | `EVERR_INGEST_KEY` is set and valid                                                                   |
| `connect: ...`                                | `everr local status` for the local endpoint                                                           |
| `tls ...`                                     | The endpoint certificate is signed by an authority the system trusts                                  |

After changes, run the instrumented path and follow [Validation](validation.md).
