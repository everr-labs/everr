---
"@everr/app": minor
"@everr/app-cloud": minor
---

Watch the browser session recording of a trace or an error. The trace page shows a Session recording row above the flamegraph, and the error detail shows the player below the stack trace. The player starts 10 seconds before the trace or the error, shows all text and inputs masked, and keeps playing through an auto-refresh while a recording is still growing. A recording downloads only when you open its player, and the download stops when you leave.

The Traces and Errors lists have a With session recording switch in their filter rail. It keeps the traces and errors that a recording covers. A trace is kept when a recording covers any of its spans, even one that starts outside the time range, so every kept row opens a page that plays.
