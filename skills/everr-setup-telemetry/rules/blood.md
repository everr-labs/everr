# Blood

Use this rule for programs written in [Blood](https://blood-lang.org). The `everr` package sends logs, traces, metrics, and errors over OTLP/HTTP.

It is built for Blood 0.0.23. Blood is pre-alpha and changes between releases, so pin that version with `blood toolchain use 0.0.23`.

## Install

```bash
blood pkg add github:everr-labs/everr@<commit-sha> --path sdk/blood/everr
```

The command changes nothing the first time. It prints `Dep` and `Grant` lines, because Blood makes each program approve what its dependencies may access. Paste them into `deps` and `grants` in `package.blood` (in a workspace, `grants` go in `workspace.blood`), then run `blood pkg lock`.

## Setup

Set up telemetry in `main`, around the whole program:

```blood
pub fn main() fails { everr.ConfigError, std.os.Errno } {
    provide { std.sys.Host, std.tasks.PoolTasks, std.Log.Null } {
        let telemetry = everr.Telemetry.new(everr.Config.from_env("checkout-api")?)?
        defer everr.Telemetry.close(move telemetry)
        everr.run(telemetry) {
            provide { everr.Exporter(telemetry) } { app() }
        }
    }
}
```

- `app` and the functions it calls declare `needs { std.Log }`. They don't depend on `everr`.
- To also print logs, add a sink from Blood's `log` package after `std.Log.Null`, such as `provide { std.sys.Host, std.tasks.PoolTasks, std.Log.Null, log.Stderr(log.Stderr.Config {}) }`.
- If `app` can fail, write `app()?` inside the block and no `?` after `everr.run(..) { .. }`. The failure leaves the function that calls `run`.

## Auto-instrumentation

Add one wrapper layer per service the program uses. Blood resolves services at compile time, so a wrapper only compiles where its service is provided:

- `everr.HttpServer` wraps `http.App`
- `everr.HttpClient` wraps `http.Client`
- `everr.Sql` wraps `sql.Db`

Put each wrapper inside `everr.run`, after `everr.Exporter(telemetry)` and after the layer it wraps:

```blood
// Inside main() fails { everr.ConfigError, std.os.Errno, sql.Error, std.sys.IoError, http.RouteConflict }
// with `Notes` derived via `@derive(http.Api)` and `NotesDb` implementing `Notes`:
provide { std.sys.Host, std.tasks.PoolTasks, std.Log.Null } {
    let telemetry = everr.Telemetry.new(everr.Config.from_env("notes-api")?)?
    defer everr.Telemetry.close(move telemetry)
    everr.run(telemetry) {
        provide {
            everr.Exporter(telemetry),
            http.DnsLookup, http.Client.Live, everr.HttpClient,
            sql.sqlite.Open("app.db", .{}), everr.Sql,
            NotesDb, Notes.Http.App, everr.HttpServer,
        } {
            http.serve(8080)?
        }
    }
}
```

- `everr.HttpServer` continues a trace from `traceparent`, and `everr.HttpClient` sends it. Logs and spans written in a handler land inside the request's span.
- Status is `Error` for a server 5xx (not 4xx), a client 4xx, 5xx or failure, and a failed SQL statement. A 5xx doesn't create an entry under Errors: call `everr.error` where the failure is handled.
- Put `everr.HttpClient` before `http.Client.Redirects` and `http.Client.Retry`, so each attempt gets its own span.
- Put `everr.Sql` before `sql.ReadOnly` and `sql.QueryBudget`. After them, savepoints fail or count against the budget.
- `http.Client.execute_all` is one span for the batch.
- Query strings, URL user info, bodies, SQL parameter values, and SQL text without parameters are never recorded. URL paths are, and so is a literal in a statement that also has parameters.
- The layers send spans, not duration metrics.
- Servers written on `http.Exchange` or `serve_handler`, and the `redis`, `grpc`, and `kv` packages, aren't covered. Write those spans by hand.

Don't also write spans by hand for what a layer traces: each request or query would show up twice.

## Environment

| Variable                      | Value                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `<otlp-url-from-status>` or `<ingestEndpoint-from-cloud-status>`. Unset, nothing is sent. |
| `EVERR_INGEST_KEY`            | The ingest key, for remote export only. Sent as `Authorization: Bearer <key>`.            |
| `OTEL_RESOURCE_ATTRIBUTES`    | `deployment.environment.name=production,service.version=<version>`                        |

- Use `https` for an endpoint outside the machine or a private network, because the ingest key travels in a header.
- `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_METRIC_EXPORT_INTERVAL`, and `OTEL_SDK_DISABLED` work as OpenTelemetry defines them.
- If several copies of the service run at once, give each a unique `service.instance.id` in `OTEL_RESOURCE_ATTRIBUTES`. Without it their metrics can't be told apart.

## Spans and logs

Use `std.Log` for jobs, business steps, and what the layers above don't cover. A log inside a span carries its trace and span IDs:

```blood
fn charge(order: u64) needs { std.Log } fails { PayError } {
    std.Log.with_span("charge order") {
        if order == 13 { fail PayError.Declined { code: 51 } }
        std.Log.info("payment accepted", [.Uint("app.order.id", order)])
    }?
}
```

- `with_span` sets the span status to `ERROR` when its block fails.
- `otel.kind` (`server`, `client`, `producer`, `consumer`, `internal`) sets the span kind, and `otel.status_description` sets the status message. Neither is sent as an attribute.
- To continue a caller's trace manually, pass its `traceparent` header as the parent: `std.Log.span_at(.Info, "", std.log.parse_traceparent(header), "GET /orders", fields)`. Close that span with `end` or `end_with`.
- A forked task doesn't inherit the active span. Pass the parent's `Span.context()` to `std.Log.span_at`.

## Errors

Call `everr.error` once, where the failure is handled, inside the span of the operation that needed it:

```blood
try { charge(order)? } catch { e => everr.error("order.charge.failed", e, [.Uint("app.order.id", order)]) }
```

It sends an Error log with `exception.message` set to the text of `e`, and `exception.type` set to the name in front of it, such as `PayError.Declined`. A derived `Show` prints every field, so give error types that hold secrets or user input their own `Show`. See [Sensitive data](sensitive-data.md).

Blood has no hook for traps (failed assertions, overflow, out-of-bounds access). A trap ends the process, and about the last second of logs and spans and up to a minute of metric updates are lost.

## Metrics

```blood
let orders = telemetry.counter("app.orders", "{order}", "Orders by outcome", ["app.order.outcome"])?
defer orders.close()
orders.inc(["paid"])?
```

`gauge` and `histogram` work the same way, and `histogram` also takes its bucket bounds. Pass one value for each attribute key, in the same order. Create each instrument once: a second one with the same name fails with `DuplicateMetric`. Follow [Metrics](metrics.md) for names, units, and cardinality.

## Limits

- Blood's TLS is unaudited. To keep it off the network, export to an OpenTelemetry Collector on the same host and let that connect to Everr.
- The exporter connects over IPv4 only.
- There is no sampling: every trace is sent, including one the caller marked as not sampled.
- With one CPU, export happens only while the program waits, for example on a socket or a sleep. For CPU-bound work there, set `BLOOD_THREADS=2`.
- Handle `SIGTERM` and let `main` return. A killed process loses as much as a trap does.

## Troubleshooting

The first failed export prints one line to stderr, `everr: telemetry export failed: <reason>`. `telemetry.stats()` returns how many records were dropped or failed, and the latest reason.

| Symptom                    | Check                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Nothing arrives, no error  | `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and `everr.Exporter` is provided inside `everr.run` |
| `HTTP 401`                 | `EVERR_INGEST_KEY` is set and valid                                                       |
| `connect: ...`             | `everr local status` for the local endpoint                                               |
| `tls bad certificate: ...` | The endpoint's certificate is signed by an authority the system trusts                    |

After changes, run the instrumented path and follow [Validation](validation.md).
