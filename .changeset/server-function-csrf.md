---
"@everr/app": patch
---

The app now rejects server function calls that come from another site or origin with `403 Forbidden`, which closes off cross-site request forgery against signed-in users. Using the app in the browser is unaffected.
