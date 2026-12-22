---
"@everr/cli": minor
"@everr/app": minor
"@everr/app-cloud": minor
---

Sign in once to use all your organizations on the same Everr installation. Approve the account in your browser, then choose your CLI default with `everr cloud org use`. Run `everr cloud org list` to find organization IDs, `everr cloud link --org <id>` to associate a Git clone with one organization, or pass `--org <id>` to a single command. `everr cloud status` shows which organization will receive the request and why.

Links from `everr apply --preview` include the destination organization. If your browser has another organization open, Everr asks you to switch before showing the preview.

**Breaking change.** Upgrade the CLI and run `everr cloud login` again, even if you only use one organization. Previous organization-bound logins no longer work. If you self-host Everr, upgrade the server too, then run `everr cloud login --url <app-url>`. CI jobs that use an API key for `everr apply` can keep using that key.
