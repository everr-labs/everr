---
"@everr/otel-web": minor
"@everr/app": patch
"@everr/app-cloud": patch
---

Session recording now follows anonymized mode. While the SDK is anonymized, the recorder does not load and nothing is recorded. It starts on `setAnonymized(false)` and stops on `setAnonymized(true)`, which drops what it held. Apps that recorded while anonymized must pass `anonymized: false`, and apps that paused the recorder for consent no longer need to. In Everr, the app and Cloud no longer pause the recorder for consent.
