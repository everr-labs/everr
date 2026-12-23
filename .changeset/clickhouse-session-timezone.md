---
"@everr/app": patch
---

App queries now pin the ClickHouse session timezone to UTC regardless of the server timezone. This keeps time ranges and chart buckets aligned for self-hosted users. On non-UTC servers, user-written dashboard SQL that relies on the session timezone now parses and formats dates in UTC. Specify a timezone explicitly if you need local time.

Existing timestamp columns now use UTC explicitly. Rows already written on a non-UTC server stay in their original local-date partitions. The migration does not rewrite those rows. On non-UTC servers, queries over rows written before the migration can miss rows near a day boundary because those rows stay in local-date partitions.
