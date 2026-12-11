---
"@everr/otel-web": patch
---

A burst of interactions that ends on the same paint now sends one `slow_interaction` span instead of one per interaction. The span is the longest interaction of the paint, and `everr.browser.interaction.count` says how many interactions ended there. Fast key bursts on Chrome for Windows used to send dozens of identical spans for one slow frame.
