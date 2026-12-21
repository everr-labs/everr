---
"@everr/app": patch
"@everr/app-cloud": patch
---

Repository and workflow pages now show each CI run's actual result and duration, matching the Runs page. Before, a run whose last job was skipped could show as skipped even when it succeeded or failed, which also skewed success rates and branch statuses. Run durations are now the run's start-to-finish time, including the repository's Duration Trends chart, and in-progress runs no longer appear on these pages.
