---
"@everr/cli": minor
"@everr/app": minor
"@everr/app-cloud": minor
---

Sign in once to use all your organizations on the same Everr installation. Approve the account in your browser, then choose your CLI default with `everr cloud org use`. Run `everr cloud org list` to find organization IDs, `everr cloud link --org <id>` to associate a Git clone with one organization, or pass `--org <id>` to a single command. `everr cloud status` shows which organization will receive the request and why.

Links from `everr apply --preview` include the destination organization. If your browser has another organization open, Everr asks you to switch before showing the preview.

Existing sessions keep their original organization. Run `everr cloud login` once more to enable switching.
