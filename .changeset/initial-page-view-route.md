---
"@everr/otel-web": patch
"@everr/app": patch
"@everr/app-cloud": patch
---

A record that has no route in `everr.route.pattern` when it's captured now gets one when it's sent, from the page it belongs to. You can start the `WebSDK` before your router exists, and the first page view of each visit still carries its route. A resolver that learns a page's pattern late (Inertia with `encryptHistory`, for example) now routes that page's page view too. A request span captured early gets its page's route, not one resolved from the request URL.

A `beforeSend` hook doesn't see the route on these records, because it's added after the hook runs. Set `everr.route.pattern` to `null` in the hook to keep it off.
