---
"@everr/app": patch
"@everr/app-cloud": patch
---

Connecting GitHub now includes a GitHub sign-in, which confirms that your GitHub account can access at least one repository in the installation. If you run Everr with your own GitHub App, set `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET`, and add `<app URL>/api/github/install/callback` as the App's first redirect URI. Installations that are already connected keep working.
