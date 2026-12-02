---
"@everr/app": minor
"@everr/app-cloud": minor
---

Open Settings from the main sidebar to manage your account and your organization in one place. Under Account, everyone gets Profile (your name, privacy preferences, and account deletion) and Security (password, Google sign-in, sessions, and MCP connections). Owners and Admins also get an Organization section with General, where you can rename the organization, Members, API keys, and third-party integrations, plus Billing in Cloud. Account settings are no longer in the profile menu, which keeps log out and, in Cloud, switching organizations. Existing links such as `/account`, `/api-keys`, `/users-management`, `/github`, and `/billing` still work.

In Privacy preferences and the consent settings dialog, use the Analytics switch and select Save to confirm your choice.

Settings opens the first section you can use. In Cloud, Owners and Admins go straight to Billing when their organization is suspended, being provisioned, or still in setup. Profile and Security remain accessible if organization access is temporarily unavailable.

In Cloud, switching organizations from any Settings page opens the selected organization's home.
