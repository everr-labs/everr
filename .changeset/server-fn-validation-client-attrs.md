---
"@everr/tanstack-start-otel": patch
---

SERVER spans now carry `user_agent.original` and `client.address`. `client.address` is the address the server resolved, so behind a proxy it reflects your `trustProxy` setting rather than a raw `X-Forwarded-For` header.

A server function called from inside another one no longer renames the request's span to its own name.
