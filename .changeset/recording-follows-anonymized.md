---
"@everr/otel-web": minor
---

Session recording now follows anonymized mode. While the SDK is anonymized, the recorder does not load. `setAnonymized(false)` starts it, and `setAnonymized(true)` stops it and drops what it held. Apps that recorded while anonymized must pass `anonymized: false`, and apps no longer need `recorder.pause()` for consent.
