# Test Flyway migrations before you deploy

This walkthrough is for projects that use Flyway with PostgreSQL. Rehearsal starts a
private PostgreSQL database in Docker on your computer, loads safe sample data into it,
applies your new versioned migrations and runs your tests. It reads your folder and
splits each file into statements the way Flyway 13.15.0 does with its default settings,
and it writes Flyway's own `flyway_schema_history` rows. It never runs Flyway, so you
don't need Java or the Flyway CLI. [SQLite projects](#sqlite-projects) work too, without
Docker.

Flyway support is new and ships in the first Core release after 2.16.0, for PostgreSQL
and SQLite.

## A failure an empty database hides

Say every account now needs a plan, and you write:

```sql
alter table accounts add column plan text not null;
```

`flyway migrate` passes on an empty database because no row lacks a plan. Production
already has accounts, and PostgreSQL rejects the column:

```text
ERROR:  23502: column "plan" of relation "accounts" contains null values
```

Flyway rolls the migration back and stops, and every later migration waits behind it.
Rehearsal runs the migration against rows like the ones you really have, so you find
this before you deploy.

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **Your migrations folder**, often `db/migration` or `sql`, with versioned migrations
  named `V`, a 14-digit timestamp, two underscores, a description and `.sql`, such as
  `V20260101000000__create_accounts.sql`. Rehearsal doesn't read other versions, such as
  `V1__` or `V1.2__`, yet.
- **Flyway's default history table**, `flyway_schema_history` in your database's current
  schema.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Create your settings file

Open Rehearsal's guide:

```bash
npx @rehearsal-db/core
```

Choose **Set the stage**. Review the proposed `rehearsal.config.mjs` and confirm to create
it. Setup recognizes a Flyway folder in `db/migration`, `src/main/resources/db/migration`,
`sql` or one of the other [usual places](configuration.md#migration-format-detection)
and adds its settings to the `postgresql` block:

```js
postgresql: {
  migrationDirectory: "db/migration",
  migrationFormat: { kind: "flyway" },
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

Setup doesn't read Flyway's own configuration. If your migrations live somewhere else,
add these lines yourself and set `runtime.target` to `"postgresql"`. Without
`migrationFormat`, Rehearsal treats the folder as plain SQL and refuses Flyway's `V` file
names. If setup adds the settings with a `CHECK` note, the note gives the reason a
rehearsal would refuse the files as they are, such as a version that isn't a timestamp.

Review every line marked `CHECK`, especially the command that runs your tests. Check that
your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with its file name. Pick the newest migration your real database
already has; every later one becomes a migration you'll rehearse.

The draft applies the migrations through that one in a throwaway PostgreSQL container,
adds three made-up rows to each table and removes everything it started. It doesn't
create Flyway's table there, so `flyway_schema_history` never appears among the sample
tables. Review the sample rows and the privacy policy it shows, then choose **Create the
baseline**.

As commands:

```bash
npx @rehearsal-db/core baseline draft --through=<file name>
npx @rehearsal-db/core baseline draft --through=<file name> --write
```

Then run the `baseline create` command it prints.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 5. Run a rehearsal

Write your next migration as usual, then choose **Run a rehearsal** in the guide. Read the
list of migrations it will apply and confirm. Rehearsal resets its private database to
your baseline and applies each waiting migration in version order, as Flyway does:

1. It splits the file into statements where Flyway splits it.
2. It sends each statement to PostgreSQL on its own, all inside one transaction.
3. It adds the migration's row to `flyway_schema_history` and commits.

Then it runs your tests.

Flyway runs a migration outside a transaction when one of its statements can't run
inside one, such as `create index concurrently`, `vacuum` or `create database`.
Rehearsal does the same and adds the row after the last statement. Flyway refuses a
migration that mixes such a statement with ordinary ones, and so does Rehearsal, before
any SQL runs. Put each one in a migration of its own.

With Flyway's default `postgresql.transactional.lock=true`, Flyway keeps its lock in a
second transaction that stays open while it runs a migration outside a transaction. Some
statements wait for that transaction forever, so Flyway hangs on them:
`create index concurrently`, `reindex` of a schema, database or system, and `vacuum full`
of every table or of `flyway_schema_history`. Rehearsal refuses a waiting migration with
one of these before any SQL runs. Statements such as `drop index concurrently` and a plain
`vacuum` finish, so they pass. Migrations your baseline already includes aren't checked,
because Flyway never runs them again.

Flyway advises turning the lock off for these statements. If your project sets
`flyway.postgresql.transactional.lock=false`, tell Rehearsal too:

```js
migrationFormat: { kind: "flyway", transactionalLock: false },
```

If a statement fails, the result names the file and a line: where PostgreSQL reports the
error when it can, otherwise the first line of the failed statement.

## SQLite projects

A project whose Flyway URL starts with `jdbc:sqlite:` sets the format in its `sqlite`
block instead. There is no Docker step: Rehearsal copies your SQLite file into a private
file of its own. When [`setup`](configuration.md#migration-format-detection) finds a
SQLite file in your project and nothing that points at PostgreSQL, it writes these lines
for you.

```js
runtime: { target: "sqlite" },
sqlite: {
  sourceDatabase: "db/app.sqlite",
  migrationDirectory: "db/migration",
  migrationFormat: { kind: "flyway" },
},
```

The [SQLite walkthrough](sqlite.md) covers the rest of the file and the privacy policy.
Four things differ from PostgreSQL:

- The baseline is a copy of a database file, so `flyway_schema_history` comes with it.
  Keep every column of the table in your privacy policy with the action `KEEP`. Rehearsal
  refuses a baseline whose rows don't match the ledger: the same versions and file names
  in order, each successful, with the checksum of the file as it is now. Otherwise Flyway
  would treat a different set as applied, or `flyway validate` would refuse a changed
  file. `flyway info` shows what your file has.
- `baseline draft` writes a row for each migration it applies, so the sample file looks
  like one Flyway built, and its drafted policy keeps them.
- The whole rehearsal runs in one transaction, as plain SQLite migrations do, and SQLite
  splits each file into statements itself. PRAGMAs and statements such as `BEGIN` are
  refused. If a statement fails, the result names the line where it starts.
- `installed_by` is empty, because Flyway's SQLite connection has no user, and
  `transactionalLock` isn't accepted, because it is a PostgreSQL setting.

Rehearsal creates `flyway_schema_history` and its index when the file has none, with the
text Flyway 13.15.0 uses on SQLite, and `verify` checks its rows after every rehearsal.

## Good to know

- Before any SQL runs, Rehearsal checks the folder against Flyway's rules. It refuses
  these files by name:
  - repeatable (`R__`), undo (`U`) and baseline (`B`) migrations;
  - callbacks, such as `afterMigrate.sql`;
  - script migrations, such as `V20260101000000__seed.sh`, and `.sql.conf` script
    settings;
  - a `.sql` file Flyway would skip, because a misnamed migration would never run in
    production either;
  - two migrations with one version;
  - a subfolder, because Flyway would also read the migrations in it.
- Rehearsal also refuses a migration that uses a `${...}` placeholder or a
  `COPY ... FROM STDIN` with inline data. Flyway replaces placeholders and sends inline
  data itself; Rehearsal doesn't yet.
- Each row has the version, a description made from the file name, type `SQL`, the file
  name, Flyway's checksum of the file, the database user (empty on SQLite), the time
  taken and success.
  `verify` checks that the rows match the migrations Rehearsal applied, checksums
  included, as `flyway validate` would.
- When a migration that runs outside a transaction fails, Flyway records a failed row.
  Rehearsal doesn't write that row; the next rehearsal starts again from your baseline.
- With PostgreSQL, leave `flyway_schema_history` out of your
  [sanitization policy](sanitization.md). Rehearsal writes its rows. With SQLite, keep
  it, as [above](#sqlite-projects).
- On PostgreSQL, `psql` never interprets the SQL: a `:variable` or a backslash command
  reaches PostgreSQL as written, as it does under Flyway.
- [SQL Insights](commands.md#static-migration-insights) and
  [impact review](commands.md#current-sandbox-data-impact) read the migrations as written.
- A baseline keeps the migrations under their own names. Names in a baseline may use only
  letters, digits, underscores and hyphens.
- Not included yet: other version styles, the migration types and
  files listed above, placeholders, a custom `table`, `schemas` or `defaultSchema`, and
  settings such as `mixed`, `group` and `outOfOrder`.

## Official documentation

- [Migrations](https://documentation.red-gate.com/fd/migrations-271585107.html)
- [Flyway schema history table](https://documentation.red-gate.com/fd/flyway-schema-history-table-273973417.html)
- [PostgreSQL database](https://documentation.red-gate.com/fd/postgresql-database-277579325.html)

## Rehearsal reference

- [Flyway configuration](configuration.md#flyway-migrations)
- [Flyway with SQLite](configuration.md#flyway-with-sqlite)
- [Draft the first baseline](baselines.md#draft-the-first-baseline)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
