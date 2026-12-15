---
"@everr/app": patch
---

Self-hosted builds no longer include browser telemetry, so they no longer show the cookie consent banner or the Privacy preferences section on the Profile page. The `VITE_EVERR_PUBLIC_INGEST_KEY` and `VITE_EVERR_INGEST_ENDPOINT` build variables no longer have an effect on self-hosted builds. Everr Cloud is unchanged.
