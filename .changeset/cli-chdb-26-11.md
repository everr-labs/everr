---
"@everr/cli": patch
---

`everr local` now runs on chDB 26.11 and uses the same ClickHouse setting defaults as Everr Cloud (`compatibility = '25.10'`), so a query you try locally returns what it returns in Cloud. Your existing local telemetry is kept when you upgrade.

Some queries that worked locally before now fail or return different values, as they already do in Cloud:

- An ISO 8601 timestamp string with `T` and `Z`, such as `Timestamp > '2026-12-15T09:00:00Z'` or `toDateTime('2026-12-15T09:00:00Z')`, is an error. Write `'2026-12-15 09:00:00'` or use `parseDateTimeBestEffort`.
- `toFloat64('0.3')` returns `0.30000000000000004`. Stored telemetry values are not affected.
