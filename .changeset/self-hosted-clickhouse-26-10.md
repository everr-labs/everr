---
"@everr/app": patch
---

The self-hosted Compose bundle now runs ClickHouse 26.10 (`clickhouse/clickhouse-server:26.10.32.31`), the version Everr Cloud runs. Pulling the new `compose.yaml` and restarting upgrades ClickHouse in place; your data and the schema are kept. Queries you run through the SQL API, dashboards, or alert rules follow the ClickHouse 26.10 behaviour, which removes the old query analyzer and makes `accurateCast` to a Nullable type fail on values it cannot parse (use `accurateCastOrNull` for the previous result).
