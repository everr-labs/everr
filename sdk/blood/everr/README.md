# everr for Blood

Sends logs, traces, metrics, and errors from a [Blood](https://blood-lang.org) program to Everr, or to any OTLP/HTTP collector. Needs Blood 0.0.23.

```bash
blood pkg add github:everr-labs/everr@<commit-sha> --path sdk/blood/everr
```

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

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to turn export on, and `EVERR_INGEST_KEY` when the endpoint needs a key.

The [setup guide](../../../skills/everr-setup-telemetry/rules/blood.md) covers permissions, spans, errors, metrics, and limits. [`example`](../example/main.blood) sends every signal.

## Develop

Run these in `sdk/blood`:

```bash
blood check && blood lint && blood test
OTEL_EXPORTER_OTLP_ENDPOINT=<otlp-url> blood run example.main
```
