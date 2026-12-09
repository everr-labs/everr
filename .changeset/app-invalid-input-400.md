---
"@everr/app": patch
"@everr/app-cloud": patch
---

A server function call whose input fails validation now answers with HTTP 400 instead of 200. The error the client receives is unchanged.
