---
"@everr/otel-web": patch
"@everr/app": patch
"@everr/app-cloud": patch
---

Records captured before you call `setRouteResolver` now get their route in `everr.route.pattern` when they are sent, as long as the resolver is registered by then. You can start the `WebSDK` before your router exists, and the first page view of each visit still carries its route. Before, it had none. A `beforeSend` hook doesn't see the route on these early records, because it is added after the hook runs.
