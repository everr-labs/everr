---
"@everr/app": patch
"@everr/app-cloud": patch
"@everr/cli": patch
---

On the Metrics page, exponential histogram values near the largest number JavaScript can represent (about 1.8e308) now count toward percentiles. Before, the bucket holding them had an infinite bound, so the percentile lines skipped every interval where that bucket held the percentile. The heatmap now gives that bucket a finite bound too.
