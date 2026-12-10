---
"@everr/otel-web": patch
---

`recorder.pause()` called before the SDK starts now holds the recorder completely: it is not downloaded, and records carry no `everr.recording.stream.id`, until `recorder.resume()`. Visitors who have not consented are no longer recorded at all.
