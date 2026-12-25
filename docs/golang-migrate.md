# Test golang-migrate migrations before you deploy

This walkthrough is for projects that use golang-migrate with PostgreSQL. Rehearsal
starts a private PostgreSQL database in Docker on your computer, loads safe sample data
into it, applies your new `.up.sql` files and runs your tests. It reads your folder the
way golang-migrate 4.20.1 does and keeps golang-migrate's own `schema_migrations` row up
to date. It never runs golang-migrate and never runs a `.down.sql` file.

golang-migrate support is new and ships in the first Core release after 2.16.0. It is for
PostgreSQL only: golang-migrate's official image has no SQLite driver, so the real tool
could never check the rows Rehearsal writes on SQLite.

## A failure an empty database hides

Say every account now needs a plan, and you write:

```sql
alter table accounts add column plan text not null;
```

`migrate up` passes on an empty database because no row lacks a plan. Production already
has accounts, and PostgreSQL rejects the column:

```text
ERROR:  23502: column "plan" of relation "accounts" contains null values
```

golang-migrate then marks the version dirty and refuses to run anything else until you
fix the database by hand. Rehearsal runs the migration against rows like the ones you
really have, so you find this before you deploy.

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **Your migrations folder**, usually `db/migrations`, with files named the way
  `migrate create -ext sql -dir db/migrations <name>` names them: a 14-digit timestamp,
  an underscore, a name and `.up.sql`, such as `20260101000000_create_accounts.up.sql`,
  with an optional matching `.down.sql`. Rehearsal doesn't read sequential versions from
  `migrate create -seq` yet.
- **golang-migrate's default history table**, `schema_migrations` in your database's
  current schema. You don't need golang-migrate installed for a rehearsal.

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
it. Setup recognizes a golang-migrate folder in `db/migrations`, `migrations` or one of
the other [usual places](configuration.md#migration-format-detection) and adds its
settings to the `postgresql` block:

```js
postgresql: {
  migrationDirectory: "db/migrations",
  migrationFormat: { kind: "golang-migrate" },
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

If your migrations live somewhere else, add these lines yourself and set `runtime.target`
to `"postgresql"`. Without `migrationFormat`, Rehearsal treats the folder as plain SQL: it
refuses a version that has both an up and a down file, and it runs files through `psql`
statement by statement instead of as one query. If setup adds the settings with a
`CHECK` note, the note gives the reason a rehearsal would refuse the files as they are,
such as sequential versions.

Review every line marked `CHECK`, especially the command that runs your tests. Check that
your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with its `.up.sql` file name. Pick the newest migration your real
database already has; every later one becomes a migration you'll rehearse.

The draft applies the up files through that one in a throwaway PostgreSQL container, adds
three made-up rows to each table and removes everything it started. It doesn't create
golang-migrate's table there, so `schema_migrations` never appears among the sample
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
your baseline and applies each waiting up file in order, as golang-migrate does:

1. It marks the version dirty in `schema_migrations`.
2. It sends the whole file to PostgreSQL as one query.
3. It marks the version clean.

Then it runs your tests.

Because the file arrives as one query, its statements succeed or fail together, as under
golang-migrate. A statement such as `create index concurrently` must be alone in its file;
with other statements beside it, PostgreSQL refuses it under golang-migrate and in a
rehearsal alike.

If a statement fails, the result names the file and, when PostgreSQL reports where in the
file the error is, the line. A syntax error or an unknown column has a line. A rejected
row, such as the null `plan` above, names only the file, as it does under golang-migrate.

## Good to know

- Before it starts a database, Rehearsal checks the folder against golang-migrate's
  rules. It refuses these files by name:
  - a `.sql` file golang-migrate would skip, because a misnamed migration would never run
    in production either;
  - an up file whose extension isn't exactly `.sql`, such as `.up.sql.bak`, which
    golang-migrate would still run;
  - two files with the same version and direction;
  - a `.down.sql` file without its `.up.sql` file, which golang-migrate would still count
    as a version.
- golang-migrate keeps one row: the last version and whether it is dirty. `verify` checks
  that the row names the last migration Rehearsal applied and is clean.
- Leave `schema_migrations` out of your [sanitization policy](sanitization.md). Rehearsal
  writes its row.
- `psql` never interprets the file: a `:variable` or a backslash command reaches
  PostgreSQL as written, as it does under golang-migrate.
- [SQL Insights](commands.md#static-migration-insights) and
  [impact review](commands.md#current-sandbox-data-impact) read the up files. Down files
  are never reviewed or run.
- A baseline keeps the up files under their own names. Names in a baseline may use only
  letters, digits, underscores and hyphens.
- Not included yet: sequential or `unix` versions, a custom
  `x-migrations-table` and `x-multi-statement`.

## Official documentation

- [Migration files](https://github.com/golang-migrate/migrate/blob/master/MIGRATIONS.md)
- [Getting started](https://github.com/golang-migrate/migrate/blob/master/GETTING_STARTED.md)
- [PostgreSQL driver](https://github.com/golang-migrate/migrate/blob/master/database/postgres/README.md)
- [FAQ, including dirty versions](https://github.com/golang-migrate/migrate/blob/master/FAQ.md)

## Rehearsal reference

- [golang-migrate configuration](configuration.md#golang-migrate-migrations)
- [Draft the first baseline](baselines.md#draft-the-first-baseline)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
