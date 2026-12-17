---
"@everr/app": patch
---

App queries now pin the ClickHouse session timezone to UTC regardless of the server timezone. This keeps time ranges and chart buckets aligned for self-hosted users. On non-UTC servers, user-written dashboard SQL that relies on the session timezone now parses and formats dates in UTC. Specify a timezone explicitly if you need local time.
