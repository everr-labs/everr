---
"@everr/cli": patch
---

The `everr-setup-telemetry` skill now sets up Laravel Rust apps. It enables Laravel's built-in trace export and adds the new `everr-laravel-rust` crate, which sends Laravel's logs to Everr and turns every failed request, job, or panic into an error grouped by where it happened, with its stack trace. The skill also keeps line tables in release builds, so those stack traces name your files and lines. For apps with browser telemetry, it also sends each response's route template to the browser, so browser requests and pages carry the same route names as the server.

Rust setups from the skill no longer send the `event <file>:<line>` names that the `tracing` log bridge puts on every log record.
