# Test Prisma Migrate 7 migrations before you deploy

This walkthrough is for projects that use Prisma Migrate **7.10.1** with PostgreSQL.
Rehearsal starts a private PostgreSQL database in Docker on your computer, loads safe
sample data into it, applies your new migrations with Prisma's own `migrate deploy` and
runs your tests.

Trying the Prisma 8 release candidate? See [Prisma 8](prisma-8.md). The two are separate:
Rehearsal never converts a Prisma 7 history. Using Prisma with SQLite? See
[SQLite projects](#sqlite-projects).

## A failure a fresh database hides

Say you make an optional field required by changing `name String?` to `name String` on
your `User` model. The migration Prisma writes contains:

```sql
ALTER TABLE "User" ALTER COLUMN "name" SET NOT NULL;
```

`prisma migrate dev` applies it to your development database without trouble when every
user there has a name. Production has users who never set one, and `prisma migrate deploy`
fails with PostgreSQL's error:

```text
ERROR:  23502: column "name" of relation "User" contains null values
```

Rehearsal runs `migrate deploy` against rows like the ones you really have, so the
missing names show up on your computer first.

## What you need

- **Node.js 22.12 or later in the 22 line, 24 or 26.**
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **Prisma 7.10.1 installed in your project**, exactly that version, with npm, pnpm,
  Bun or Yarn. Yarn Plug'n'Play isn't supported; see
  [package managers](configuration.md#package-managers). Rehearsal never installs
  Prisma, generates Prisma Client, runs your Prisma configuration or loads your
  environment files.
- **Your migrations in `prisma/migrations`**: a `migration_lock.toml` with the
  `postgresql` provider, and folders named `<14-digit-version>_<name>` that each hold a
  `migration.sql`.
- **Lowercase table and column names in the database.** If your models use capitals,
  map them with `@@map` and `@map`.
- **Core 2.1 or later**, and Starter 0.1.26 or later if you use VS Code. Drafting sample
  data needs Core 2.11.0 or later.

### Patch the `effect` and `mysql2` dependencies in Prisma 7

Prisma 7.10.1 depends on versions of two packages with known high-severity advisories:
`effect` ([GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)) and
`mysql2` ([GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)).
Prisma installs `mysql2` even when your database is PostgreSQL, so both apply to you. Add
these overrides to your `package.json`, keeping any overrides you already have:

```json
{
  "overrides": {
    "@prisma/config@7.10.1": {
      "effect": "3.22.1"
    },
    "prisma@7.10.1": {
      "mysql2": "3.25.0"
    }
  }
}
```

Bun reads these overrides as written; pnpm and Yarn spell them differently. Then update your
lockfile with scripts turned off.
[Prisma 7 dependency maintenance](configuration.md#native-prisma-migrations) shows the
overrides and lockfile command for each package manager. Rehearsal
never changes your dependencies for you.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Create your settings file

Install your project's dependencies, then open Rehearsal's guide.

```bash
npx @rehearsal-db/core
```

Choose **Set the stage**. Review the proposed `rehearsal.config.mjs` and confirm
to create it.

**On Core 2.11.0**, set `runtime.target` to `"postgresql"` and add the
Prisma 7 settings to your existing `postgresql` block.
Set `migrationDirectory` to your Prisma migration folder.

```js
postgresql: {
  migrationDirectory: "prisma/migrations",
  migrationTool: {
    kind: "prisma",
    version: "7.10.1",
    packageDirectory: "node_modules/prisma",
  },
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

**On Core 2.12.0 and later**, setup drafts the settings above through
[automatic detection](configuration.md#migration-tool-detection) when the supported
versions are installed. Verify the paths and versions before running.

Review every line marked `CHECK`, especially the test command.

Check that your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with the folder name, such as `20260101000000_init`, or just its
14-digit version. Pick the newest migration your real database already has; every later
one becomes a migration you'll rehearse.

The draft applies each migration's SQL file in a throwaway PostgreSQL container. It never
runs Prisma. It records the history Prisma keeps in its own table, adds three made-up rows
to each table and removes everything it started. Review the sample rows and the privacy
policy it shows, then choose **Create the baseline**.

The same steps as commands:

```bash
npx @rehearsal-db/core baseline draft --through=20260101000000_init
npx @rehearsal-db/core baseline draft --through=20260101000000_init --write
```

Then run the `baseline create` command it prints.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 5. Run a rehearsal

Create your next migration with Prisma as usual, then choose **Run a rehearsal** in the
guide. Read the list of migrations it will apply and confirm. Rehearsal checks the
migration files and your installed Prisma, resets its private database to your baseline,
runs `migrate deploy` there and then runs your tests.

If a migration fails, the result line doesn't name a file: Prisma applies the migrations
itself, and Rehearsal holds back its output. Rehearsal keeps the private database as it
was and won't continue on its own. Once you've fixed the migration,
`npx @rehearsal-db/core reset` restores the private database from your baseline so you
can run again. Rehearsal never rolls back SQL or repairs migration history for you.

## Good to know

- Rehearsal checks your migration history, not whether the database schema has drifted
  from it.
- Missing, changed, failed or rolled-back history is refused rather than repaired.
- Updating Prisma's dependencies changes what you approve, so the next run asks you to
  review again. Your baseline stays valid.
- Checking a large installation can take a while.
- This profile is tested on PostgreSQL 17, Ubuntu 24.04 x64 and Node.js 24. Other
  computers aren't tested for the Prisma part.
- The [GitHub Action](ci.md) rehearses Prisma 7 pull requests.

## SQLite projects

From the first release after 2.18.0, Rehearsal also rehearses Prisma Migrate migrations
on SQLite, with no Docker and no Prisma package to install. It reads your migrations
folder the way Prisma 7.10.1's `migrate deploy` does, applies each `migration.sql` itself
in a SQLite sandbox and writes Prisma's own `_prisma_migrations` rows, so
`prisma migrate status` treats the result as its own. Follow the
[SQLite walkthrough](sqlite.md) with these settings:

```js
runtime: { target: "sqlite" },
sqlite: {
  sourceDatabase: "data/app.db",
  migrationDirectory: "prisma/migrations",
  migrationFormat: { kind: "prisma" },
},
```

`rehearsal setup` writes them for you when your schema's datasource sets
`provider = "sqlite"`. It takes `migrationDirectory` from `migrations.path` in
`prisma.config.ts`, or the folder beside the schema, and `sourceDatabase` from a local
`file:` URL.

What a SQLite rehearsal checks:

- **The folders.** Each subfolder is one migration, applied in name order, with its SQL
  in `migration.sql`. A folder without `migration.sql`, a folder name that isn't a number
  and a name, a number that doesn't increase in name order and a `migration_lock.toml`
  for another provider are refused by name with `PRISMA_MIGRATION_UNREADABLE`.
- **One transaction.** Prisma applies a migration without a transaction, so a failure
  leaves part of it applied and a failed row to resolve. Rehearsal runs every waiting
  migration in one transaction, so you see the failure first and the sandbox is
  unchanged.
- **Foreign keys.** When Prisma rebuilds a table to change a column, it turns foreign
  keys off around the rebuild, so rows that refer to the table are kept, even with
  `onDelete: Cascade`. Rehearsal keeps foreign keys off while migrations run, accepts
  exactly the PRAGMAs Prisma writes for a rebuild, and checks every foreign key once each
  file has run. It refuses the file if a row refers to one that doesn't exist. A file
  that relies on a cascade outside a rebuild, such as deleting parent rows, is refused,
  because no cascade runs while foreign keys are off.
- **Prisma's history.** After each migration, Rehearsal records a finished row with the
  folder name and the SHA-256 of `migration.sql`, as Prisma does. Keep every column of
  `_prisma_migrations` in your privacy policy with `KEEP`. `baseline create` refuses
  records whose rows don't match the ledger, including a failed migration that was never
  resolved, and `verify` checks them after every rehearsal.

Tested with migrations from Prisma 7.10.1 and its schema engine's `migrate deploy` and
`migrate status`, on macOS and Node.js 24. See
[Prisma Migrate with SQLite](configuration.md#prisma-migrate-with-sqlite) for the exact
rules.

## Official documentation

- [Prisma Migrate](https://www.prisma.io/docs/orm/prisma-migrate)
- [Mapping model names to database names](https://www.prisma.io/docs/orm/prisma-schema/data-model/database-mapping)

## Rehearsal reference

- [Prisma 7 configuration](configuration.md#native-prisma-migrations)
- [Prisma Migrate with SQLite](configuration.md#prisma-migrate-with-sqlite)
- [Draft the first baseline](baselines.md#draft-the-first-baseline)
- [Why historical migrations are locked](baselines.md#why-historical-migrations-are-locked)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Rehearse every pull request](ci.md)** — The GitHub Action runs this same rehearsal in CI.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
