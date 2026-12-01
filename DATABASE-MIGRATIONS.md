# Database migrations

App and Cloud share the application PostgreSQL schema and its migration history.
Cloud adds billing tables through its own history. App and Cloud use separate
PostgreSQL databases in the development stack and in their deployments. Each
Cloud database runs both histories.

## Ownership

| Location                     | Owns                                        | Tracking table                     |
| ---------------------------- | ------------------------------------------- | ---------------------------------- |
| `packages/app/drizzle`       | Shared application tables                   | `drizzle.__drizzle_migrations`     |
| `packages/cloud/src/drizzle` | Billing, subscriptions, and checkout tables | `drizzle.__everr_cloud_migrations` |

Tracking tables record applied migrations. They do not isolate SQL objects, so
each table definition needs one owner. Make shared schema changes in App and
Cloud-only changes in Cloud. Do not generate migrations while iterating on schema
changes.

## Startup

App applies the App history to its database. Cloud applies the App history
followed by its own history to a separate database. Both applications run
migrations during server startup. Production builds include the executable SQL
and journals under `.output/drizzle`.

This migration code does not upgrade pre-split Cloud databases directly.
Restored Cloud databases must already contain the App and Cloud migration
baselines.

## ClickHouse

Every migration is a file in one of three directories. The directory selects
the product that applies it.

| Directory                             | Owns                                                       | Applied by |
| ------------------------------------- | ---------------------------------------------------------- | ---------- |
| `packages/app/clickhouse`             | Tables, views, functions, grants on them, SQL query limits | App, Cloud |
| `packages/app/clickhouse/self-hosted` | Installation-wide SQL API role and its grant to `sql_api`  | App        |
| `packages/cloud/clickhouse`           | Tenant row policies, per-organization provisioning grants  | Cloud      |

Migrations never create a database or a user, and never set a password. The
deployment creates them before the app first starts, from the passwords it
generated, and the migrations grant each user its access:

- Self-hosted: `deploy/clickhouse-init.sh` creates the `otel` and `app`
  databases and the `collector_rw`, `app_ro`, `app_admin` and `sql_api` users.
  The ClickHouse image runs it on every start, so a newer release can add a
  user. It never changes an existing user's password. An installation that
  brings its own ClickHouse creates the same databases and users with these
  names.
- Cloud: the infrastructure creates the databases and the `collector_rw`,
  `app_ro` and `app_admin` users. Provisioning creates each organization's SQL
  API user.

The dev stack runs `deploy/clickhouse-init.sh` for the self-hosted server and
`scripts/dev/clickhouse-cloud-init.sql` for the Cloud one.

The four-digit number is one sequence across the three directories. A number is
used once. A new file takes the next number.

Each application applies its files in file-name order, after its PostgreSQL
migrations and under the same lock. Vite bundles the SQL
into the server, and `default.everr_clickhouse_migrations` records each applied
file name with a SHA-256 of the file as written.

Applied files are immutable. If an applied file changes at all, a comment
included, startup fails before running anything. A pull request fails the same check against the
base branch, so a changed or deleted migration cannot merge. Put every change
in a new file with the next number, including a new version of a function
(`CREATE OR REPLACE FUNCTION`).

The runner sends a file one statement at a time: it drops `--` line comments
and splits on `;`. Do not put `;` or `--` inside a quoted string, and do not
use block comments.

ClickHouse DDL is not transactional. A file that fails partway runs again from
its first statement, so every statement must be safe to repeat (`IF NOT EXISTS`,
`OR REPLACE`). Use `OR REPLACE` for a row policy, not `DROP` then `CREATE`: the
table has no tenant filter between the two statements.

The collector's `clickhouseexporter` reads a table's columns once, when it
starts. If a column it can omit (`EventName`, the `*Keys` arrays) is not there
yet, it leaves that column out of every insert until it restarts. A migration
that adds such a column to a table the collector writes must run before the
collector starts, or give the column a `DEFAULT` that is correct without the
insert, as `EventName` in `0016-create-recordings.sql` does. Self-hosted
`compose.yaml` starts the collector after the app is healthy. On Cloud, roll
out the app first, or restart the collector after the migration has run.

Startup applies them only when `CLICKHOUSE_MIGRATION_PASSWORD` is set, connecting
as `CLICKHOUSE_MIGRATION_USERNAME` (default `default`) with a 10-minute request
timeout. A timed-out statement can still be running on the server. The retry
sends the same query id with `replace_running_query`, so ClickHouse cancels
that run before starting it again. A statement can bind `{name:Type}`
parameters from the values the product passes. `GRANT` does not accept
parameters.
`pnpm db:migrate` applies only the PostgreSQL histories.

### Seeds

A migration that needs more than SQL gets a seed: `NNNN-<name>.seed.ts`
next to `NNNN-<name>.sql`, with one function as its default export. Use it for
work that depends on what the server holds, such as one statement per existing
ClickHouse user. Startup fails when the default export is not a function.

```ts
import type { ClickHouseSeed } from "../src/db/clickhouse-sql.ts";

const seed: ClickHouseSeed = async ({ query, command }) => {
  const users = await query<{ name: string }>(
    "SELECT name FROM system.users WHERE startsWith(name, {prefix:String})",
    { prefix: "sql_api_" },
  );
  for (const { name } of users) {
    await command("ALTER USER {name:Identifier} SETTINGS PROFILE 'sql_api_profile'", { name });
  }
};

export default seed;
```

`query` and `command` take the values for the `{name:Type}` placeholders as
their second argument. A value is a string or a number. Pass every value that
comes from the server this way.
Do not put it in the SQL string: a name can hold a backtick or a quote. `GRANT`
does not accept parameters, so check a name against a strict pattern before it
goes into a `GRANT`.

The runner calls the seed once, after the file's statements and before the
journal row, on the migration connection. A seed that throws leaves the
migration pending, so the next start runs the statements and the seed again.
Make it safe to repeat, and keep it short: startup waits for it under the
migration lock. Before the runner sends the statements of a migration that has
a seed, it stops the queries that an earlier run of that seed left on the
server it connects to.

A seed imports only types, and reaches the server only through `query` and
`command`. A server that upgrades across several versions runs an old seed with
the current code, so a constant that the seed imported could have changed since
the migration was written.

- The journal hashes the SQL file only. Editing a seed after its migration
  is applied changes nothing where it already ran. A new server runs the
  edited seed.
- A seed runs with its migration or never. Adding one to a migration that
  is already on the base branch fails the pull request check. Put it next to a
  new migration file, which can hold only a comment.
- Deleting a seed that is on the base branch fails the pull request check. A
  new server would apply the migration without it.
- A seed also runs on a new, empty server, and must do nothing wrong there.
- A seed sees the server once. Something the previous application version
  creates after that, during a rolling deploy, is not covered.

### Local store

The CLI's local store (`everr local start`) has its own files, in
`collector/localcollector/migrations`. `0001-setup.sql` creates its databases,
as a deployment does for a server. Each other file is a copy of the file with
the same name in `packages/app/clickhouse` or its `self-hosted` directory,
without the statements chDB cannot run: users, roles, grants, row policies,
settings profiles and quotas. chDB has one implicit user. A file that holds
only such statements has no copy, and Cloud's files have none.

When you add a file to `packages/app/clickhouse` or `self-hosted`, copy it to
`collector/localcollector/migrations` and delete those statements from the
copy. A test in `packages/app/src/app/clickhouse-migration-files.test.ts` fails when
the two directories differ in any other way.

The local store applies its files the way a server does: in file-name order,
with the same statement split, and each file once. It differs in three ways.

- It never runs a seed. If the local store needs the result of a seed, write
  that work as a repeatable SQL statement in the local file.
- It records the applied files in `.everr-store.json` in the chDB directory,
  not in `default.everr_clickhouse_migrations`.
- If a statement of an applied file changed, the local store deletes its data
  and applies every file again. It does not stop startup, because local
  telemetry is a cache. The recorded hash covers the statements as the split
  gives them, so a reworded comment does nothing. A comment line added or
  removed inside a statement changes that statement.

The parity test compares the same statements with the hosted file, and a hosted
file never changes. A change to an existing local file that passes the test
therefore cannot delete local data. Only a raised `Version` does that on
purpose.

A new file applies on the next `everr local start`, and the local data stays.
To make every local store start empty, raise `Version` in
`collector/localcollector/internal/store/version.go`. Do that when a store that
an older CLI built must not be reused and no migration file shows why, for
example after a chDB upgrade that cannot read the old files.

`TestOpenBuildsTheSchemaFromTheEmbeddedMigrations` applies every local file to
a real chDB. When chDB cannot run a statement, the test fails with the file
name and the statement.

## Verification

Use separate disposable PostgreSQL databases before changing an existing
installation. Check fresh and repeated App startup against the App database,
fresh and repeated Cloud startup against the Cloud database, and preservation of
each product's data.
