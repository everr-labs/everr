# Blood

Use this rule for programs written in [Blood](https://blood-lang.org). The `everr` package sends logs, traces, metrics, and errors over OTLP/HTTP.

It is built for Blood 0.0.23. Blood is pre-alpha and changes between releases, so pin that version with `blood toolchain use 0.0.23`.

## Install

```bash
blood pkg add github:everr-labs/everr@<commit-sha> --path sdk/blood/everr
```

The command changes nothing the first time. It prints one `Dep` line and five `Grant` lines, because Blood makes each program approve what its dependencies may access. Paste them into `deps` and `grants` in `package.blood` (in a workspace, `grants` go in `workspace.blood`), then run `blood pkg lock`.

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
- To also print logs, replace `std.Log.Null` with a sink from Blood's `log` package, such as `log.Stderr(..)`.
- If `app` can fail, write `app()?` inside the block and no `?` after `everr.run(..) { .. }`. The failure leaves the function that calls `run`.

## Environment

| Variable                      | Value                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `<otlp-url-from-status>` or `<ingestEndpoint-from-cloud-status>`. Unset, nothing is sent. |
| `EVERR_INGEST_KEY`            | The ingest key, for remote export only. Sent as `Authorization: Bearer <key>`.            |
| `OTEL_RESOURCE_ATTRIBUTES`    | `deployment.environment.name=production,service.version=<version>`                        |

`OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_METRIC_EXPORT_INTERVAL`, and `OTEL_SDK_DISABLED` work as OpenTelemetry defines them.

If several copies of the service run at once, give each a unique `service.instance.id` in `OTEL_RESOURCE_ATTRIBUTES`. Without it their metrics can't be told apart.

## Spans and logs

Use `std.Log`. A log inside a span carries its trace and span IDs:

```blood
fn charge(order: u64) needs { std.Log } fails { PayError } {
    std.Log.with_span("POST /charges", [.Str("otel.kind", "client"), .Str("server.address", "payments.example.com")]) {
        if order == 13 { fail PayError.Declined { code: 51 } }
        std.Log.info("payment accepted", [.Uint("app.order.id", order)])
    }?
}
```

- `with_span` sets the span status to `ERROR` when its block fails.
- `otel.kind` (`server`, `client`, `producer`, `consumer`) sets the span kind, and `otel.status_description` sets the status message. Neither is sent as an attribute.
- To continue a caller's trace, pass its `traceparent` header as the parent: `std.Log.span_at(.Info, "", std.log.parse_traceparent(header), "GET /orders", fields)`. Close that span with `end` or `end_with`.
- A forked task doesn't inherit the active span. Pass the parent's `Span.context()` to `std.Log.span_at`.

## Errors

Call `everr.error` once, where the failure is handled, inside the span of the operation that needed it:

```blood
try { charge(order)? } catch { e => everr.error("order.charge.failed", e, [.Uint("app.order.id", order)]) }
```

It sends an Error log with `exception.message` set to the text of `e`, and `exception.type` set to the name in front of it, such as `PayError.Declined`. A derived `Show` prints every field, so give error types that hold secrets or user input their own `Show`. See [Sensitive data](sensitive-data.md).

Blood has no hook for traps (failed assertions, overflow, out-of-bounds access). A trap ends the process, and telemetry from about the last second is lost.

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
- With one CPU, export happens only while the program waits, for example on a socket or a sleep. For CPU-bound work there, set `BLOOD_THREADS=2`.
- Handle `SIGTERM` and let `main` return. A killed process loses about the last second.

## Troubleshooting

The first failed export prints one line to stderr, `everr: telemetry export failed: <reason>`. `telemetry.stats()` returns how many records were dropped or failed, and the latest reason.

| Symptom                    | Check                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Nothing arrives, no error  | `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and `everr.Exporter` is provided inside `everr.run` |
| `HTTP 401`                 | `EVERR_INGEST_KEY` is set and valid                                                       |
| `connect: ...`             | `everr local status` for the local endpoint                                               |
| `tls bad certificate: ...` | The endpoint's certificate is signed by an authority the system trusts                    |

After changes, run the instrumented path and follow [Validation](validation.md).
