---
"@everr/cli": minor
---

You can now send telemetry to Everr from programs written in [Blood](https://blood-lang.org). The new `everr` Blood package exports logs, traces, metrics, and errors, with one-line wrapper layers for automatic HTTP server, HTTP client, and SQL spans, and the `everr-setup-telemetry` skill knows how to install and set it up. It needs Blood 0.0.23.
