---
"@everr/app": patch
"@everr/app-cloud": patch
"@everr/cli": patch
---

The traces and errors lists load the next page again when you scroll to the end. Before, they stopped at the first 50 rows until you changed the time range or refreshed. On a screen taller than the loaded rows, the traces, errors and logs lists now keep loading pages until the list fills it.

When loading more logs fails, the logs you already loaded stay on screen with a Retry banner above them, as on the traces and errors pages. Before, the error replaced the whole list. The Retry banner on the logs, traces, errors and metrics pages no longer shows the raw error text.
