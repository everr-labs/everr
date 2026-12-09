---
"@everr/tanstack-start-otel": minor
"@everr/app": patch
"@everr/app-cloud": patch
---

A server function call whose input fails its validator now answers with HTTP 400 instead of 200, so the request's SERVER span records `http.response.status_code` 400. The client still receives and rethrows the validation error as before. Only Standard Schema validators (Zod, Valibot, ArkType) are recognized.

SERVER spans now carry `user_agent.original` and `client.address`. `client.address` is the address the server resolved, so behind a proxy it reflects your `trustProxy` setting rather than a raw `X-Forwarded-For` header.

A server function called from inside another one no longer renames the request's span to its own name.
