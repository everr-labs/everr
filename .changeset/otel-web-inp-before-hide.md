---
"@everr/otel-web": patch
---

The INP vital now includes interactions that the browser reported just before the page became hidden. Such an interaction was left out of the INP, and its `slow_interaction` span missed the exit flush.
