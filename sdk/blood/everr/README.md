# everr for Blood

Provide `everr.Live` in `main` to send logs, traces, metrics, and errors from a [Blood](https://blood-lang.org) program to Everr or any OTLP/HTTP collector. Needs Blood 0.0.25.

```bash
blood pkg add github:everr-labs/everr-blood@v0.13.1 --name everr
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

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to turn export on, and `EVERR_INGEST_KEY` when the endpoint needs a key.

The [docs](https://everr.dev/docs/integrations/blood) show how to trace HTTP and SQL, and how to send errors and metrics. [`example`](https://github.com/everr-labs/everr/blob/main/sdk/blood/example/main.blood) sends every signal.

`everr-labs/everr-blood` is published from [`everr-labs/everr`](https://github.com/everr-labs/everr), and each release overwrites it.
