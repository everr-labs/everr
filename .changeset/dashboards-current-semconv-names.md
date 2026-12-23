---
"@everr/app": patch
---

The Node.js Runtime, RPC Services and Serverless Functions dashboards now read the current OpenTelemetry names (`v8js.memory.heap.space.size`, `rpc.status_code`, `faas.invocation.id`) as well as the deprecated ones. The Node.js heap limit is now the total of all heap spaces; it used to be the largest one, so the heap percentage was too high.
