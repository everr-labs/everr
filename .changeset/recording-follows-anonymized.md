---
"@everr/otel-web": minor
---

Session recording now follows anonymized mode. While the SDK is anonymized, the recorder does not load. `setAnonymized(false)` starts it, and `setAnonymized(true)` stops it and drops what it held. Apps that recorded while anonymized now record only after `setAnonymized(false)`, and no longer need `recorder.pause()` for consent.
