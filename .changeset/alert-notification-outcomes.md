---
"@everr/app": patch
---

Alert notifications are more reliable in these cases:

- A firing alert no longer loses its page when a silence that holds it ends or is canceled at the moment it is reconsidered.
- Canceling a silence now releases every alert it was holding right away, also one it started holding a moment before the cancel. Before, such an alert waited for the silence's original end.
- An alert that was already announced no longer pages again when the only new alert in its group is silenced or dropped.
- A recovery no longer pages for an alert whose firing page never went out, including one that found no channel to go to.
- An alert that found no channel is no longer listed in a later notification once a channel exists again.
- Deleting a rule while its alerts are being grouped no longer records two outcomes for the same alert in its history.
- A silence that matches only recoveries (`status = resolved`) no longer lets an alert that already resolved page as firing.
- An alert that already paged is no longer marked as suppressed in its history when a later silence matches it or its rule loses its channels.
