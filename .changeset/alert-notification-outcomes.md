---
"@everr/app": patch
---

Alert notifications are more reliable in four cases. A firing alert no longer loses its page when a silence that holds it ends or is canceled at the moment it is reconsidered. An alert that was already announced no longer pages again when the only new alert in its group is silenced or dropped. A recovery no longer pages for an alert whose firing page never went out. And an alert that already paged is no longer marked as suppressed in its history when a later silence matches it or its rule loses its channels.
