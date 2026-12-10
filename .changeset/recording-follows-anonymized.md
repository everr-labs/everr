---
"@everr/otel-web": minor
---

Session recording now runs only outside anonymized mode. `setAnonymized(false)` starts it, and `setAnonymized(true)` stops it and drops what it recorded. You no longer need `recorder.pause()` to wait for consent. If you recorded in anonymized mode before, recording now starts only after `setAnonymized(false)`.
