# Test Drizzle migrations before you deploy

This walkthrough is for projects that use Drizzle Kit migrations with PostgreSQL and the
`pg` driver. Rehearsal starts a private PostgreSQL database in Docker on your computer,
loads safe sample data into it, applies your new migrations with Drizzle Kit's own
`migrate` and runs your tests. Using Drizzle with SQLite or a local libSQL file? See
[SQLite projects](#sqlite-projects).

## A failure an empty database hides

Say you add a check to your schema so an invoice total can't be negative, and Drizzle Kit
generates:

```sql
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_total_cents_check" CHECK ("invoices"."total_cents" >= 0);
```

`drizzle-kit migrate` passes on an empty database because there is nothing to check.
Production has one refund stored as a negative total, and PostgreSQL rejects the
constraint:

```text
ERROR:  23514: check constraint "invoices_total_cents_check" of relation "invoices" is violated by some row
```

Rehearsal runs the migration against rows like the ones you really have, so you learn
about the refund before you deploy.

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **These exact packages installed in your project**, as ordinary files inside the
  project: `drizzle-kit` 0.31.11, `drizzle-orm` 0.45.4 and `pg` 8.23.1. The `esbuild`
  that Drizzle Kit uses must be a 0.25 release, 0.25.4 or later. npm, pnpm, Bun and
  Yarn installs work, except Yarn Plug'n'Play; see
  [package managers](configuration.md#package-managers).
- **No other PostgreSQL client that Drizzle Kit could pick up.** If Drizzle Kit can find
  `postgres`, `@vercel/postgres` or `@neondatabase/serverless`, Rehearsal refuses, so it
  can never quietly use a different client than `pg`.
- **Your migrations folder**, often `drizzle`, with its SQL files and
  `meta/_journal.json`, and Drizzle's default history table,
  `drizzle.__drizzle_migrations`.
- **Core 2.2 or later**, and Starter 0.1.27 or later if you use VS Code. Drafting sample
  data and the GitHub Action need Core 2.11.0 or later.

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
Drizzle settings to your existing `postgresql` block.
Match `migrationDirectory` to the `out` folder in `drizzle.config.*` (usually
`drizzle`).

```js
postgresql: {
  migrationDirectory: "drizzle",
  migrationTool: {
    kind: "drizzle",
    kitVersion: "0.31.11",
    ormVersion: "0.45.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/drizzle-kit",
    ormPackageDirectory: "node_modules/drizzle-orm",
    driverPackageDirectory: "node_modules/pg",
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

Rehearsal runs Drizzle Kit's `migrate` against its private database using a
configuration it writes itself. It doesn't generate migrations or run `push`.
Review every line marked `CHECK`, especially the command that runs your tests.

Check that your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with the journal entry's tag or its SQL file name. Pick the
newest migration your real database already has; every later one becomes a migration
you'll rehearse.

The draft applies each migration's SQL file in a throwaway PostgreSQL container. It never
runs Drizzle Kit. It records the history Drizzle keeps in its own table, adds three
made-up rows to each table and removes everything it started. Review the sample rows and
the privacy policy it shows, then choose **Create the baseline**.

As commands, with your journal tag:

```bash
npx @rehearsal-db/core baseline draft --through=<journal-tag>
npx @rehearsal-db/core baseline draft --through=<journal-tag> --write
```

Then run the `baseline create` command it prints.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 5. Run a rehearsal

Generate your next migration with Drizzle Kit as usual, then choose **Run a rehearsal**
in the guide. Read the list of migrations it will apply and confirm. Rehearsal checks
your installed packages, resets its private database to your baseline, runs Drizzle Kit's
`migrate` there and then runs your tests.

Drizzle Kit applies all waiting migrations in one transaction and rolls them all back
when one fails. So if a migration fails, the result line doesn't name a file. Rehearsal
keeps the private database as it was and won't continue on its own. Once you've fixed the
migration, `npx @rehearsal-db/core reset` restores it from your baseline so you can run
again.

## Good to know

- Later migrations may only add journal entries after the ones in your baseline. A change
  to the journal's formatting asks you to approve again.
- Rehearsal never changes your project files or regenerates history.
- Limits: 10,000 journal entries, 8 MiB per file and 64 MiB in total.
- Not included: statement-level failure details, impact measurements on a live sandbox,
  preparation from a copy of real data, Storage and Client generation.
- Tested on PostgreSQL 17, Ubuntu 24.04 x64 and Node.js 24. Other computers aren't tested
  for the Drizzle part.
- The [GitHub Action](ci.md) rehearses Drizzle pull requests from Core 2.11.0.

## SQLite projects

From Core 2.19.0, Rehearsal also rehearses Drizzle Kit migrations on
SQLite, with no Docker and no Drizzle package to install. It reads `meta/_journal.json`
and the SQL files the way drizzle-orm 0.45.4's migrator does, applies them itself in a
SQLite sandbox and writes Drizzle's own `__drizzle_migrations` rows, so drizzle-orm
treats the result as its own. Follow the [SQLite walkthrough](sqlite.md) with these
settings:

```js
runtime: { target: "sqlite" },
sqlite: {
  sourceDatabase: "data/app.db",
  migrationDirectory: "drizzle",
  migrationFormat: { kind: "drizzle" },
},
```

`rehearsal setup` writes them for you when `drizzle.config.*` sets `dialect: "sqlite"`
or `dialect: "turso"`. It takes `migrationDirectory` from `out` and `sourceDatabase` from
a local `dbCredentials.url`. With `dialect: "sqlite"` it also chooses the driver from
`package.json`, as `drizzle-kit migrate` does; see **Foreign keys** below.

What a SQLite rehearsal checks:

- **The journal.** Each entry is one migration, `<tag>.sql` at the top of the folder,
  applied in the journal's order. A missing file, a `.sql` file the journal doesn't list,
  a tag listed twice and a `when` no later than the entry before it are refused by name
  with `DRIZZLE_MIGRATION_UNREADABLE`.
- **One statement per section.** drizzle-orm sends the text between
  `--> statement-breakpoint` lines to SQLite as one statement. With the libsql driver,
  drizzle-orm 0.45.4 runs only the first statement of a section that holds two and still
  records the migration as applied. Rehearsal refuses such a section, and an empty one,
  naming its line, so a hand-edited file can't lose a statement quietly.
- **Foreign keys.** They follow the driver that applies your migrations, because
  Drizzle's two drivers treat them differently:
  - **libsql, the default.** `drizzle-kit migrate` uses `@libsql/client` whenever it is
    installed. Foreign keys are off while migrations run, so the table rebuilds
    drizzle-kit writes, between `PRAGMA foreign_keys=OFF;` and `PRAGMA foreign_keys=ON;`,
    work on tables other rows refer to. Once each file has run, Rehearsal checks every
    foreign key and refuses the file if a row refers to one that no longer exists;
    libsql would keep that broken reference.
  - **better-sqlite3.** Foreign keys stay on, and SQLite ignores those two PRAGMA lines
    inside the migration's transaction. A rebuild of a table other rows refer to then
    stops at its `DROP TABLE`. When the foreign key says `ON DELETE cascade`, the rebuild
    deletes those rows instead, and with `ON DELETE set null` it clears their keys. To
    rehearse your migrations this way, add the driver, which needs Core 2.21.0 or later:

    ```js
    migrationFormat: { kind: "drizzle", driver: "better-sqlite3" },
    ```

    `setup` writes it when `package.json` lists `better-sqlite3` and not
    `@libsql/client`, with a CHECK note to confirm, and keeps libsql when it lists
    both. If your code turns foreign keys off around `migrate()`, leave `driver` out.
    A refused rebuild names its file, statement and line; the
    [reference](configuration.md#drizzle-with-sqlite) lists each case.
- **Drizzle's history.** After each migration, Rehearsal records the file's SHA-256 and
  its journal `when` in `__drizzle_migrations`, as drizzle-orm does. Keep the table's
  `id`, `hash` and `created_at` columns in your privacy policy with `KEEP`.
  `baseline create` refuses records whose rows don't match the ledger, and `verify`
  checks them after every rehearsal.

**Turso and libSQL.** A local libSQL file is a SQLite file: set it as `sourceDatabase`.
Rehearsal never reads a remote `libsql://` database, and when `dbCredentials.url` names
one, `setup` leaves `sourceDatabase` for you to set.

**Cloudflare D1.** When wrangler applies the files Drizzle Kit generates, follow the
[D1 walkthrough](d1.md) instead.

Tested with files from drizzle-kit 0.31.11 and the libsql migrator of drizzle-orm 0.45.4
with `@libsql/client` 0.18.0, on macOS and Node.js 24. The better-sqlite3 setting was
compared there with the better-sqlite3 migrator of drizzle-orm 0.45.4 and better-sqlite3
13.2.0, which opens a database with foreign keys on. A rehearsal ended with the same
schema, rows and history the driver wrote, and so did a table rebuild whose
`ON DELETE cascade` and `set null` rows the driver deleted or cleared. Where the driver
stopped at a rebuild's `DROP TABLE`, or refused to commit one because of a deferred
foreign key, the rehearsal failed for the same reason. `ON DELETE restrict` and
`set default` are checked against SQLite's own foreign key rules, not against a run of
the driver. See [Drizzle with SQLite](configuration.md#drizzle-with-sqlite) for the
exact rules.

## Official documentation

- [Drizzle migrations](https://orm.drizzle.team/docs/migrations)
- [Drizzle Kit overview](https://orm.drizzle.team/docs/kit-overview)

## Rehearsal reference

- [Drizzle configuration and limits](configuration.md#native-drizzle-migrations)
- [Drizzle with SQLite](configuration.md#drizzle-with-sqlite)
- [Drizzle baseline format](baselines.md#native-drizzle-baseline-format)
- [Draft the first baseline](baselines.md#draft-the-first-baseline)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Rehearse every pull request](ci.md)** — The GitHub Action runs this same rehearsal in CI.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
