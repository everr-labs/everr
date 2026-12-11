---
"@everr/cli": minor
---

New `everr sourcemaps upload <dir> --service <name> [--version <v>] [--url-prefix <path>]` uploads the source maps of a browser build, so minified frames in browser errors and profiles can be read as original files, lines, and functions. It sends each `*.js.map` with the bundle beside it, together with the repository and commit from git, and prints one line per map and a summary. It exits nonzero when any map fails. In CI it uses `EVERR_API_KEY` with the apply capability, like `everr apply`, and on your machine the saved login. Pass the same `--version` as the WebSDK `serviceVersion`. Without `--version`, it warns when a bundle name has no content hash, because the next build's maps would replace these.
