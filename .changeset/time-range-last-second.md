---
"@everr/app": patch
"@everr/app-cloud": patch
"@everr/cli": patch
---

Time ranges now include logs and alert events from their last second. Before, a range ending at 04:59:59.999 stopped at 04:59:59.000, so "Today" missed the last second of the day and live ranges missed the newest logs until the next refresh.
