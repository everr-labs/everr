---
"@everr/cli": patch
---

The `everr-setup-telemetry` skill now sets up Laravel for Rust apps. It enables Laravel's built-in trace export and adds the new `everr-laravel-rust` crate, which sends Laravel's logs to Everr and turns every failed request, job, or panic into an error grouped by where it happened.
