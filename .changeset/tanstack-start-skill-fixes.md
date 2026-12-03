---
"@everr/cli": patch
---

The `everr-setup-telemetry` skill sets up TanStack Start apps more safely:

- The CSRF middleware it adds now checks only server functions. Before, it checked every request, so opening a page from a bookmark or the address bar could return 403. Before adding the middleware to an app that has none, the skill also checks whether any server function is called from another origin, since those calls would start failing.
- The browser SDK now starts once the router exists, so the first page view of each visit carries its route in `everr.route.pattern`. Before, only page views after the first navigation had it.
