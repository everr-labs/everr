# Run Everr with Docker Compose

The [self-hosting guide](https://everr.dev/docs/self-hosting) covers the same
steps, plus a reverse proxy example.

This stack runs the Everr app, collector, PostgreSQL, and ClickHouse on one
machine. It pulls the `everr-app` and `everr-collector` images from
`ghcr.io/everr-labs`, pinned to the release this file ships with, and the stock
`clickhouse/clickhouse-server` image. Docker with Compose and OpenSSL are required.

From the repository root:

```sh
cd deploy
./configure.sh
```

Optionally edit the generated `.env` and set `EMAIL_DSN` (an `smtp://` or `smtps://` URL)
and `EMAIL_FROM` (an address your relay permits). Email is used for invitations,
verification, and password recovery. URL-encode special characters in SMTP
credentials; single-quote `.env` values containing `$`.

Invitation links are shown once after creation. Copy the link before closing
the dialog. Inviting the same email again creates a new link and cancels the
previous invitation. With SMTP configured, recipients must verify their email
before accepting; they can request a verification email from the invitation page.

Without SMTP, invitations can be shared by link and accepted without a separate
email verification step. Accepting an invitation does not mark the email address
as verified. Password recovery directs users to their installation administrator;
operators can use the recovery commands below.

Start the stack:

```sh
docker compose up -d --wait
```

Open <http://localhost:3000> and create the workspace and its owner. The first
person to complete setup becomes the owner. Setup closes once the workspace
exists, and concurrent attempts cannot create another workspace.

ClickHouse runs the stock `clickhouse/clickhouse-server` image. On every start,
`clickhouse-init.sh` creates the `otel` and `app` databases and the
`collector_rw`, `app_ro`, `app_admin` and `sql_api` users from the passwords in
`.env`, if they are missing. It never changes an existing user's password. The
app then connects as `default` and applies its PostgreSQL and ClickHouse
migrations: the table definitions, the grants for those users, and SQL query
limits from `packages/app/clickhouse` and its `self-hosted` directory, without
tenant policies or per-organization provisioning privileges.
An upgrade needs the release's `compose.yaml`, `clickhouse-init.sh` and
`collector.yaml` as well as its app and collector images, both at the same
version. See Versions below.
The collector starts after the app is healthy, because it reads the landing table
columns when it starts. Run the app and collector images at the same version.
Self-hosted telemetry does not stamp a tenant, and queries do not filter by tenant.
Workers run inside the app; no separate worker service is needed.

## Remote access

Ports bind to `127.0.0.1` by default. Put a TLS reverse proxy in front of the
app (port 3000) and OTLP/HTTP receiver (port 4318). Set `BETTER_AUTH_URL` to the
public app origin and `EVERR_PUBLIC_INGEST_URL` to the public collector base URL,
then run `docker compose up -d`. Keep the collector's `/v1/traces`, `/v1/logs`,
and `/v1/metrics` paths intact and forward the `Authorization` and `Origin`
headers. A containerized proxy must join this Compose network or reach the host
ports explicitly. OTLP/gRPC uses port 4317 and needs a gRPC-capable proxy.

Set `TRUST_PROXY` so the app reads the original scheme and host from your proxy's
`X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-For` headers. It is off
by default, because any client can send those headers:

- `true` trusts every peer. Use it only when the proxy is the sole way to reach
  port 3000 (the default `BIND_ADDRESS` of `127.0.0.1` keeps other machines out)
  and it overwrites those headers instead of passing client values through.
- A comma-separated list of IP addresses trusts only those peers. A proxy on the
  host usually reaches the container from the Docker bridge gateway (for example
  `172.18.0.1`), and a containerized proxy from its own address on this network.
- `loopback` fits only a proxy that connects from `127.0.0.1` or `::1` inside the
  app's network namespace.

An unrecognized value stops the app at startup.

`BIND_ADDRESS`, `APP_PORT`, `OTLP_HTTP_PORT`, and `OTLP_GRPC_PORT` can override
the published listeners. Changing ports does not update the public URLs for you.
PostgreSQL, ClickHouse, and the collector health endpoint have no published ports.

## Send telemetry

Create an ingest key in Everr and configure your application's OpenTelemetry
exporter with the collector's public URL and the key:

```sh
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer YOUR_INGEST_KEY"
OTEL_SERVICE_NAME=my-app
```

Use the reachable collector URL for remote applications. Browser applications
need a public ingest key with their origin allowed. Send a request through your
application and check its service in Everr's traces, logs, or metrics explorer.
The collector rejects unauthenticated ingestion and derives workspace and
retention from the verified key. It keeps queued telemetry on a persistent volume.

Browser session recordings from `@everr/otel-web` are stored in ClickHouse's
`app.recordings` table, which the app creates on startup, and play in the trace
view and the error detail. They are kept apart from logs, and the SQL API reads
every column except `Body`. They follow the logs retention window and queue
under `recordings/` on the collector volume. Recordings sent before the table
existed stay in the logs and do not play.

The SQL API uses one restricted ClickHouse user, `sql_api`. Its password is
generated in `.env` as `CLICKHOUSE_SQL_API_PASSWORD`. GitHub webhook ingestion is not configured by this
Compose bundle. Retention defaults to 30 days;
set `EVERR_RETENTION_DAYS` to a supported window in `.env` to change it.

MCP clients that sign in through a hosted callback must be on an allowlist.
Clients on your computer always work. To allow another client, add its callback
URI to `MCP_OAUTH_ALLOWED_REDIRECT_URIS` in `.env` and restart the app. See
[MCP server](https://everr.dev/docs/coding-agents/mcp-server#which-clients-can-connect).

## Operations

### Connect the CLI

Run:

```sh
everr cloud login --url http://localhost:3000
```

Use the installation's reachable app URL for remote access. After device approval,
the CLI saves one session with the API URL and token in your user configuration
directory. Subsequent query and resource commands use that session. A successful
login to another installation or account replaces it. See [CLI sessions](../packages/cli/README.md#installations-and-sessions).

Select the intended organization when approving the login in your browser.
For instrumentation setup, `everr cloud status --json`
advertises the configured `EVERR_PUBLIC_INGEST_URL` as `ingestEndpoint`. Save that
endpoint in the application's exporter configuration, with an ingestion key for
the same workspace. It is fetched live rather than stored in the CLI session.
Ordinary queries do not require endpoint discovery.

### Manage the stack

```sh
docker compose ps
docker compose logs --tail=100 app collector
docker compose down
```

`down` preserves data. **`down --volumes` deletes this installation's data.**
Keep `.env` with your backups: it contains database credentials, the authentication
secret, and the fixed SQL API user password. The configuration
script refuses to overwrite it. Changing database passwords in `.env` does not
rotate credentials in an initialized database.

Named volumes hold PostgreSQL data, ClickHouse data, and the collector queue.
Keep the Compose project name stable so subsequent starts use the same volumes.
Back up both databases and the secrets before changing versions. PostgreSQL and
ClickHouse migrations run automatically when the new app version starts. The app
records each applied ClickHouse file in `default.everr_clickhouse_migrations`
and runs only the files that table does not list. Review schema changes before
upgrading an existing installation.

The app's ClickHouse write user is `app_admin`. An installation created when it
was named `web_app_admin` gets `app_admin` on its first start with this version,
with the same password. The old user is not used any more and can be dropped:
`DROP USER IF EXISTS web_app_admin`.

### Versions

The app and collector images share one version, the same as the `everr` CLI.
ClickHouse runs a pinned stock image and gets its schema from the app, so it has
no Everr version. `compose.yaml` pins the release it ships with. To pin another
release, set `EVERR_VERSION` in `.env`:

```sh
EVERR_VERSION=0.10.2
```

`EVERR_VERSION` sets both images, so the app and collector stay at the same
version. The collector reads `collector.yaml` from this directory, not from the
image. The release that added session recordings also added the `routing`
connector to the file. With an older `collector.yaml`, recording Segments stay in
`logs`, where the SQL API can read them. With an older collector image, the
collector fails at startup with an unknown component `routing`. To upgrade,
update this checkout to the release, so `compose.yaml`, `clickhouse-init.sh` and
`collector.yaml` match its images, then run:

```sh
git pull
docker compose pull
docker compose up -d --wait
```

The new app applies the ClickHouse files that `default.everr_clickhouse_migrations`
does not list yet, then the collector restarts against the new columns. Do not
pin an older version than the one the installation already ran: the app does
not roll back ClickHouse migrations.

Each release is also tagged by minor version (`0.10`) and as `latest`.

To build the images from this checkout instead of pulling them:

```sh
docker compose -f compose.yaml -f compose.build.yaml up -d --build --wait
```

Development uses `pnpm dev` and its separate dependency configuration.
Run installation commands from this directory to select the deployment stack.

## Account recovery

The self-hosted image includes a recovery command. Run it from this directory
with the installation's existing `.env`. PostgreSQL must be running; if needed,
start it with `docker compose up -d postgres`.

To generate a one-time password reset link:

```sh
docker compose run --rm --no-deps app .output/server/recovery.mjs --email admin@example.com
```

The link expires after 15 minutes and opens the existing password reset page.
`BETTER_AUTH_URL` must be the app's reachable public URL, and the web app must
be running when the user opens the link. Share the link privately with the
account holder.

The command operates only on existing accounts with local passwords. It
immediately invalidates the account's sessions and previous password reset
links, without changing workspace membership, role, or email-verification
status. Completing a reset link also invalidates sessions created since the
link was issued. Accounts that only use an external identity provider must
be recovered through that provider.

The command is built alongside the self-hosted server by `pnpm build`. It needs
database configuration and `BETTER_AUTH_URL`. It does not start the web server
or workers, and requires neither SMTP nor ClickHouse.
