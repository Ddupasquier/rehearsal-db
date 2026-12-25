# Test dbmate migrations before you deploy

This walkthrough is for projects that use dbmate migrations with PostgreSQL. Rehearsal
starts a private PostgreSQL database in Docker on your computer, loads safe sample data
into it, applies the up blocks of your new migrations and runs your tests. It reads your
files the way dbmate 2.39.0 does and records each version in dbmate's own
`schema_migrations` table. It never runs dbmate and never runs a down block.
[SQLite projects](#sqlite-projects) work too, without Docker.

dbmate support is new and ships in the first Core release after 2.16.0, for PostgreSQL
and SQLite.

## A failure an empty database hides

Say you make email addresses unique and write:

```sql
-- migrate:up
create unique index users_email_key on users (email);

-- migrate:down
drop index users_email_key;
```

`dbmate up` passes on an empty database because there is nothing to compare. Production
has two accounts with the same address, and PostgreSQL rejects the index:

```text
ERROR:  23505: could not create unique index "users_email_key"
```

Rehearsal runs the migration against rows like the ones you really have, so you find the
duplicate before you deploy.

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **Your dbmate migrations folder**, usually `db/migrations`, with files named the way
  `dbmate new` names them: a 14-digit timestamp, an underscore and a name, such as
  `20260101000000_create_users.sql`. Each file has a `-- migrate:up` block followed by
  a `-- migrate:down` block, as dbmate requires.
- **dbmate's default history table**, `schema_migrations` in your database's current
  schema. You don't need dbmate installed for a rehearsal.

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
it. Setup recognizes a dbmate folder in `db/migrations` or one of the other
[usual places](configuration.md#migration-format-detection) and adds the dbmate settings
to the `postgresql` block:

```js
postgresql: {
  migrationDirectory: "db/migrations",
  migrationFormat: { kind: "dbmate" },
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

If your migrations live somewhere else, add these lines yourself and set `runtime.target`
to `"postgresql"`. Without `migrationFormat`, Rehearsal treats the files as plain SQL and
runs their down blocks too. If setup adds the settings with a `CHECK` note, the note
gives the reason a rehearsal would refuse the files as they are.

Review every line marked `CHECK`, especially the command that runs your tests. Check that
your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with its file name. Pick the newest migration your real database
already has; every later one becomes a migration you'll rehearse.

The draft applies the up blocks through that file in a throwaway PostgreSQL container,
adds three made-up rows to each table and removes everything it started. It doesn't create
dbmate's table there, so `schema_migrations` never appears among the sample tables. Review
the sample rows and the privacy policy it shows, then choose **Create the baseline**.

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
your baseline, applies each waiting file's up blocks in order, records each version in
`schema_migrations` and then runs your tests.

Each up block runs in its own transaction, as under dbmate. A block whose directive reads
`-- migrate:up transaction:false` runs without one, and PostgreSQL receives the whole
block as one query, as dbmate sends it. So a statement such as
`create index concurrently` needs a `transaction:false` block of its own; with other
statements beside it, PostgreSQL refuses it under dbmate and in a rehearsal alike.

If a statement fails, the result names the file and the line where the statement ends. In
a `transaction:false` block it names the block's `-- migrate:up` line instead.

## SQLite projects

A project whose dbmate URL starts with `sqlite:` sets the format in its `sqlite` block
instead. There is no Docker step: Rehearsal copies your SQLite file into a private file of
its own. When [`setup`](configuration.md#migration-format-detection) finds a SQLite file
in your project and nothing that points at PostgreSQL, it writes these lines for you.

```js
runtime: { target: "sqlite" },
sqlite: {
  sourceDatabase: "db/development.sqlite3",
  migrationDirectory: "db/migrations",
  migrationFormat: { kind: "dbmate" },
},
```

The [SQLite walkthrough](sqlite.md) covers the rest of the file and the privacy policy.
Three things differ from PostgreSQL:

- The baseline is a copy of a database file, so dbmate's `schema_migrations` table comes
  with it. Keep the table in your privacy policy with `version` set to `KEEP`. Rehearsal
  refuses a baseline whose rows don't list exactly the migrations in the ledger, because
  dbmate would treat a different set as applied. `dbmate status` shows what your file
  has.
- `baseline draft` records a version for each migration it applies, so the sample file
  looks like one dbmate built, and its drafted policy keeps them.
- The whole rehearsal runs in one transaction, as plain SQLite migrations do. A
  `transaction:false` block runs inside it, and PRAGMAs and statements such as `BEGIN` are
  refused, so the `PRAGMA foreign_keys=off` table rebuild isn't supported. If a statement
  fails, the result names the line where it starts.

Rehearsal creates `schema_migrations` when the file has none, as
`"schema_migrations" (version varchar(128) primary key)`, the table dbmate's SQLite
driver creates, and `verify` checks its rows after every rehearsal.

## Good to know

- Before it starts a database, Rehearsal checks every file the way dbmate parses it: each
  section needs a `-- migrate:up` block and then a `-- migrate:down` block, and only
  comments and blank lines may come before the first one. A file that breaks a rule is
  refused by name.
- dbmate records a file's version after its last up block. `verify` checks that
  `schema_migrations` lists exactly the migrations Rehearsal applied.
- With PostgreSQL, leave `schema_migrations` out of your
  [sanitization policy](sanitization.md). Rehearsal writes its rows. With SQLite, keep
  it, as [above](#sqlite-projects).
- [SQL Insights](commands.md#static-migration-insights) and
  [impact review](commands.md#current-sandbox-data-impact) read only the up blocks, so a
  `drop table` in a down block is never reported as a change you're about to make.
- Transaction blocks go through `psql`, as plain SQL files do, so a `psql` command such
  as `\copy` would run in a rehearsal but fail under dbmate.
- Not included yet: versions other than 14 digits, a custom
  `--migrations-table` and dbmate's `schema.sql`.

## Official documentation

- [Creating migrations](https://github.com/amacneil/dbmate#creating-migrations)
- [Migration options](https://github.com/amacneil/dbmate#migration-options)
- [Schema migrations table](https://github.com/amacneil/dbmate#schema-migrations-table)

## Rehearsal reference

- [dbmate configuration](configuration.md#dbmate-migrations)
- [Draft the first baseline](baselines.md#draft-the-first-baseline)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
