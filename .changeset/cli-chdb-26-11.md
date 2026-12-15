---
"@everr/cli": patch
---

`everr local` now runs on chDB 26.11, which behaves like the ClickHouse version Everr Cloud runs, so queries you try locally behave the same in Cloud. Your existing local telemetry is kept when you upgrade. Queries follow the newer ClickHouse behaviour: the old query analyzer is gone, and `accurateCast` to a Nullable type now fails on values it cannot parse (use `accurateCastOrNull` for the previous result).
