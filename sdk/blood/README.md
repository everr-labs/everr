# Everr SDK for Blood

[`everr`](./everr) is the package, and [`example`](./example/main.blood) sends every signal. Each release publishes the package to [`everr-labs/everr-blood`](https://github.com/everr-labs/everr-blood).

## Develop

Run these in `sdk/blood`:

```bash
blood check && blood lint && blood test
OTEL_EXPORTER_OTLP_ENDPOINT=<otlp-url> blood run example.main
```
