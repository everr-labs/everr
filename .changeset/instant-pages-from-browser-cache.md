---
"@everr/app": minor
"@everr/app-cloud": minor
---

Pages you have opened before now show their last results as soon as they load, then update when the current data arrives. This covers the dashboard and runbook lists, the metrics catalog, and the totals, histograms and filters of the Logs and Traces pages. Dashboards and runbooks themselves, their panels and variables, metric charts and profiles are not kept in your browser. A result is kept for 30 days, until you sign out, or until loading it again fails, and it survives Everr releases: only a result that a release made incompatible is dropped and fetched again. If something you saw before is gone or no longer yours to see, Everr stops showing it from then on.
