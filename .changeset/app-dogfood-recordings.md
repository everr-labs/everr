---
"@everr/app": patch
"@everr/app-cloud": patch
---

When you accept analytics cookies, the app now records your session with all text and inputs masked, and sends a Clip of it to the app's own telemetry when an error or a failed request happens. Without consent it records nothing. A self-hosted app sends this only when you configure its own browser telemetry.
