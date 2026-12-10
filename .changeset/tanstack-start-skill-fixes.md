---
"@everr/cli": patch
---

The `everr-setup-telemetry` skill now limits the CSRF middleware it adds to TanStack Start apps to server functions. Before, it checked every request, so opening a page from a bookmark or the address bar could return 403. Before adding the middleware to an app that has none, the skill also checks whether any server function is called from another origin, since those calls would start failing.
