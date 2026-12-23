# Contributing to Everr

## Development

Install dependencies with `pnpm install`, then run `pnpm dev`. This starts App,
Cloud, PostgreSQL, a ClickHouse container for each product, and their native
collectors. [Worktree development](docs/development.md) covers prerequisites,
Portless URLs, configuration, and shutdown.

On first startup, packages without local dotenv configuration inherit their
`.env` from the main worktree with permissions `0600`. Existing worktree settings
stay untouched. The private key is included in `GITHUB_APP_PRIVATE_KEY`.

Use Node 24, pnpm, Go 1.26, Make, Docker with Compose, and Process Compose.
The CLI is built with the same Go toolchain. It loads chDB at runtime, so it
needs no C compiler.

### Local email with Mailpit

`pnpm dev` starts a checkout-scoped Mailpit with Docker-assigned loopback ports.
Cloud sends email to Mailpit. The self-hosted App sends email only when
`EMAIL_DSN` and `EMAIL_FROM` are configured in `packages/app/.env`.
Open Mailpit's UI using the address returned
by `docker compose -p <project> -f scripts/dev/compose.yaml port mailpit 8025`.
The project name is printed by Docker during startup. Mailpit's messages are
throwaway development data.

### GitHub webhooks and Smee

Plain `pnpm dev` starts GitHub receivers for App and Cloud and enables Smee using
each application's existing configuration. Keep the same `GITHUB_APP_*` and
`SMEE_CHANNEL` settings in `packages/app/.env` and `packages/cloud/.env`. Cloud
uses the same default Vite modes as App. No extra profile, shell exports, or
collector configuration copy is required.

For a new GitHub App:

1. Create a channel at <https://smee.io/new> and put its id in `SMEE_CHANNEL` in
   the selected package's dotenv file.
2. Create a GitHub App in [GitHub developer settings](https://github.com/settings/apps).
   Set its webhook URL to the Smee channel URL. Give it Actions read permission
   and subscribe to Workflow job and Workflow run events. Set both a
   redirect URI and the setup URL to `<app URL>/api/github/install/callback`,
   turn on "Redirect on update" so that an existing installation can be linked,
   and leave "Request user authorization (OAuth) during installation" off.
   `<app URL>` is `BETTER_AUTH_URL`, and the redirect URI must match it exactly:
   GitHub reports a mismatch on its own page, so it does not reach Everr's logs.
   Under Optional features, keep "User-to-server token expiration" on.
3. Put the App ID, client ID, client secret, install URL, private key, state secret and matching webhook
   secret in the existing `GITHUB_APP_*` settings shown in that package's
   `.env.example`. Reuse configured values when they already exist.
4. Run `pnpm dev`, connect the installation from `/github`, and redeliver a
   workflow webhook to check Runs and logs.

Smee forwards to its matching application's `/webhook/github` endpoint using
Vite's actual port. Each application's worker replays signed events to its own
native collector's private GitHub receiver. Cloud shares usage accounting and
durable queues across public OTLP and GitHub replay; self-hosted buffers in memory. Production collector configuration is
unchanged.

### Develop bundled skills

The public Everr skills live in `skills/`. The CLI embeds them at build time, and
`npx skills add everr-labs/everr` discovers them. Their `.agents/skills/` symlinks
and `.claude/skills` pointer use those same files during development.

```sh
npx skills add . --list
```

### Other development surfaces

Use `pnpm dev:docs` for the docs site and `pnpm dev:storybook` for Storybook.
`pnpm dev:local` starts the CLI browser UI, Go backend, and local collector;
`pnpm dev:local:ui` starts only its Vite surface against a running development CLI.
`pnpm dev:cli` rebuilds embedded assets and the debug CLI, and `pnpm build:cli`
builds the release. The CLI version comes from `packages/cli/package.json`;
signing settings can be supplied in `packages/cli/.env`.

### Verify a change

Each product surface has a verification skill that launches an isolated instance,
drives it the way a user does, and keeps the evidence under `.verify-everr/artifacts/`:

- [verify-cli](.agents/skills/verify-cli/SKILL.md): the `everr` CLI and its local stack.
- [verify-collector](.agents/skills/verify-collector/SKILL.md): the collector distributions against a throwaway ClickHouse, with no application.
- [verify-web-app](.agents/skills/verify-web-app/SKILL.md): App and Cloud. It launches an isolated
  `pnpm dev` graph with its own state, database project, Portless service names, and
  Mailpit, and uses the same startup and collector configuration as development.
- [verify-docs](.agents/skills/verify-docs/SKILL.md): the docs and landing site.

### GitHub installation ownership model

- A GitHub App `installation_id` is scoped to the install target account (user/org), not the individual user who clicks install.
- Everr enforces exclusive mapping: one `installation_id` can be linked to only one tenant.
- If another tenant tries to link the same installation, the app returns `github_install=error&reason=already_linked`.
- This keeps another tenant from taking over an installation that is already linked.
- Before linking an installation, Everr sends the user through GitHub sign-in and checks that they can access at least one repository in the installation. Otherwise the app returns `github_install=error&reason=installation_not_accessible`.

Downsides:

- A customer cannot intentionally share one GitHub installation across multiple Everr tenants.
- If a customer accidentally creates multiple Everr orgs, they must consolidate to one org or uninstall/reinstall with a different GitHub account scope.
- Customer support may be needed to resolve mistaken links (for example, unlinking and relinking the installation).
- True cross-tenant shared views require a different data model than a single-tenant installation mapping.

Practical examples:

- Same tenant, different users:
  User A and User B both belong to the same Everr org and both click install for the same GitHub org. They resolve to the same `installation_id`, and linking succeeds (no ownership conflict).
- Different tenants, same GitHub org install:
  Tenant A links installation `12345`. Tenant B later tries to link installation `12345` and receives `github_install=error&reason=already_linked`.
- Repo selection changes:
  A user adds/removes repositories inside an existing GitHub installation. The `installation_id` does not change, so tenant ownership stays the same.
- Uninstall and reinstall:
  If the app is uninstalled and reinstalled, GitHub may create a new installation context. The new install goes through link flow again and creates/updates mapping for that new `installation_id`.
