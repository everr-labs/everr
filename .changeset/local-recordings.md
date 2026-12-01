---
"@everr/cli": patch
---

`everr local` stores the recording Segments that `@everr/otel-web` sends in the `recordings` table, not in `logs`, as a server installation does. Read them with `everr local query`: the `logs` columns plus `session_id`, `stream_id`, `segment_index`, `segment_end_ms`, `clip_start_ms`, `clip_id`, `trigger`, and `truncated`.

The first start adds the table and keeps the telemetry already stored. A CLI from before this release does not know the table, so going back to one deletes the local telemetry on its first start.

Segments stored before this release stay in `logs`. They are not moved, and retention removes them.
