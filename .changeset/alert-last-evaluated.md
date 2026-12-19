---
"@everr/app": patch
---

An alert rule's detail panel now shows when the rule last ran and, separately, when it last breached. "Last evaluated" used to show the last time the rule matched its condition, so a rule that ran on schedule but had never breached read "Never". It now updates on every run, and the new "Last breached" row shows the last time a row matched the condition, or "Never" if none has.
