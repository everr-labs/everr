---
"@everr/cli": patch
---

The "new version available" notice now prints to stderr on every command, including piped and `--json` output, so you see it even when an agent or script runs the CLI. Machine-readable stdout stays clean, and the notice prints before any error message. The daily release check runs while your command does, and a failed check is recorded so it is not retried for a day. When the CLI's data directory is read-only, as in some sandboxes, it records the check in a private directory under the system temp directory instead. Set `EVERR_NO_UPDATE_NOTICE=1` to turn the notice off. It is also off when the `CI` environment variable is set (`CI=false` or `CI=0` keeps it on), and for `everr upgrade`, `everr uninstall` and `everr wrap`. API, login, release check and upgrade requests from the CLI now carry an `everr-cli/<version>` User-Agent.
