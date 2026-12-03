---
"@everr/cli": patch
---

The "new version available" notice now prints to stderr on every command, including piped and `--json` output, so you see it even when an agent or script runs the CLI. Machine-readable stdout stays clean. The daily release check runs while your command does, and a failed check is not retried for a day, so an unreachable network costs at most one short timeout a day. When the CLI's data directory is read-only, as in some sandboxes, it records the check in the system temp directory instead. Set `EVERR_NO_UPDATE_NOTICE=1` to turn the notice off. It is also off when the `CI` environment variable is set (`CI=false` keeps it on), and for `everr upgrade` and `everr wrap`. Requests from the CLI to Everr now carry an `everr-cli/<version>` User-Agent.
