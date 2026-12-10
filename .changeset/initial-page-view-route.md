---
"@everr/otel-web": minor
"@everr/app": patch
"@everr/app-cloud": patch
---

Records now get their route in `everr.route.pattern` when the SDK sends them, from the page they belong to. A request span carries its page's route, not the route of the request URL. You can start the `WebSDK` before your router exists, and a resolver that learns a page's pattern late (Inertia with `encryptHistory`, for example) still routes the records that are not sent yet, including the first page view of each visit when it waits in the batch. Before, those records had no route.

`beforeSend` and `onRecord` no longer see `everr.route.pattern`, because the SDK adds it after the hook runs. Setting `everr.route.pattern` yourself, in `beforeSend`, `setAttributes`, or on a record, still wins, and setting it to `null` drops the route.

`InstrumentationContext.route()` is removed. Instrumentations that read the current route can call your own route resolver with `ctx.page().url`.
