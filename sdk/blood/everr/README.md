# everr for Blood

Provide `everr.Live` in `main` to send logs, traces, metrics, and errors from a [Blood](https://blood-lang.org) program to Everr or any OTLP/HTTP collector. Needs Blood 0.0.23.

```bash
blood pkg add github:everr-labs/everr-blood@v0.14.0 --name everr
```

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

Add `everr.HttpServer` (after `http.App`), `everr.HttpClient` (after `http.Client`), and `everr.Sql` (after `sql.Db`) in the same `provide` block to trace incoming requests, outgoing HTTP calls, and SQL queries. List only the layers your program uses. `everr.HttpServer` and `everr.HttpClient` also record `http.server.request.duration` and `http.client.request.duration` (except `execute_all`), while `everr.Sql` sends spans only.

Call `everr.error` where a failure is handled, and `everr.count`, `everr.gauge`, and `everr.observe` from code that declares `needs { everr.Metrics }`. Put `log.Stderr(log.Stderr.Config {})` before `everr.Live(...)` to print logs locally too. End HTTP servers with `http.serve_on_signals`, and open its signals before `everr.Live`: on Linux, `SIGTERM` otherwise ends the program at once.

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to turn export on, and `EVERR_INGEST_KEY` when the endpoint requires a key.

The [setup guide](https://github.com/everr-labs/everr/blob/main/skills/everr-setup-telemetry/rules/blood.md) covers permissions, auto-instrumentation, spans, errors, metrics, buffering, and limits. [`example`](https://github.com/everr-labs/everr/blob/main/sdk/blood/example/main.blood) sends every signal.

`everr-labs/everr-blood` is published from [`everr-labs/everr`](https://github.com/everr-labs/everr), and each release overwrites it.
