---
"@everr/cli": patch
---

`everr local` now runs on chDB 26.11 and uses the same ClickHouse setting defaults as Everr Cloud (`compatibility = '25.10'`), so a query you try locally returns what it returns in Cloud. For example, `toStartOfInterval` on a timestamp column now returns `DateTime`, as in Cloud. Your existing local telemetry is kept when you upgrade.
