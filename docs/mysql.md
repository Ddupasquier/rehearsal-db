# Test MySQL migrations before you deploy

This walkthrough is for projects that keep their database changes as plain `.sql` files,
or as Prisma Migrate, Drizzle Kit, Knex or TypeORM migrations, and run MySQL 8.4. Rehearsal starts a private MySQL database in Docker on your computer,
loads safe sample data into it, applies your new migrations and runs your tests. Core
rejects hosted targets. Check that your app and tests also use
[local settings](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

MySQL support needs Core 2.20.0 or later. So does MariaDB 11.8, which is
its own target with the same steps; [MariaDB](#mariadb) lists what differs.
[Prisma and Drizzle migrations](#prisma-and-drizzle-migrations),
[Knex migrations](#knex-migrations) and [TypeORM migrations](#typeorm-migrations) need
Core 2.21.0 or later.

## A failure an empty database hides

Say a migration makes email addresses unique:

```sql
ALTER TABLE accounts ADD UNIQUE INDEX accounts_email (email);
```

On a database built from your migrations the table is empty, so the change passes. In
production two rows hold `Ana@example.com` and `ana@example.com`. The default
`utf8mb4_0900_ai_ci` collation compares them as equal, so MySQL stops the migration:

```text
ERROR 1062 (23000): Duplicate entry 'ana@example.com' for key 'accounts.accounts_email'
```

Rehearsal runs the migration against rows like the ones you really have, under the
same `sql_mode` and collation, so you find the clash before you deploy.

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running on your computer. `docker info`
  should finish without an error.
- **The MySQL 8.4 image Rehearsal pins**, downloaded once. Rehearsal never downloads
  images itself, and it runs this exact build:

  ```bash
  docker pull mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea
  ```

- **Your migrations in one folder**, each named `YYYYMMDDHHMMSS_name.sql`: a 14-digit
  timestamp, an underscore and a name, such as `20260101000000_create_accounts.sql`.
  Names may use letters, digits, underscores and hyphens. Keep other files out of that
  folder.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Create your settings file

Rehearsal doesn't guess MySQL from your files, so name it. Preview the settings:

```bash
npx @rehearsal-db/core setup --target=mysql
```

Add `--write` to create them. In the guide (`npx @rehearsal-db/core`), choose **Set the
stage**, then **MySQL**. Then open `rehearsal.config.mjs` and check every line marked
`CHECK`. The MySQL part looks like this:

```js
mysql: {
  migrationDirectory: "database/migrations",
  runtimeWorkdir: ".rehearsal/runtime",
  database: "app",
  user: "rehearsal",
  // sqlMode: "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION",
  // collation: "utf8mb4_0900_ai_ci",
},
runtime: {
  target: "mysql",
  applicationUrl: "http://localhost:5175",
  projectId: "example-app-rehearsal",
  databasePort: 58322,
},
```

| Setting              | What it does                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `migrationDirectory` | The folder of plain SQL files, applied in name order, or of your Prisma, Drizzle, Knex or built TypeORM migrations.                                    |
| `migrationFormat`    | `{ kind: "prisma" }` or `{ kind: "drizzle" }` for [Prisma and Drizzle migrations](#prisma-and-drizzle-migrations). Leave it out for plain SQL files.   |
| `migrationTool`      | The packages your project installs for [Knex](#knex-migrations) or [TypeORM](#typeorm-migrations) migrations. It can't be set with `migrationFormat`.  |
| `runtimeWorkdir`     | Rehearsal's private working folder. It must be `runtime` inside `baseline.artifactDirectory`.                                                          |
| `database`           | The one database your app uses. Lowercase letters, digits and underscores, up to 32 characters; not `mysql`, `sys` or a schema MySQL keeps for itself. |
| `user`               | The account your app connects as. It has rights on that one database only, and it can't be `root`.                                                     |
| `sqlMode`            | The `sql_mode` the server runs with. Set the one production uses: it changes what a migration accepts. The default is MySQL 8.4's own.                 |
| `collation`          | The server's `utf8mb4` collation. The default is `utf8mb4_0900_ai_ci`.                                                                                 |
| `bufferPoolMiB`      | The InnoDB buffer pool, from 32 to 1024 MiB. The default is 128.                                                                                       |

A baseline records the `sql_mode` and collation it was made with, and a rehearsal
refuses a server whose settings differ. `projectId` may be up to 52 characters, so
the volume name stays within Docker's limit.

Your app and tests get the database through `application.environmentVariables`. Map the
values you need from Rehearsal's private runtime file:

```js
application: {
  proofCommand: "npm test",
  environmentVariables: {
    DATABASE_URL: "primary:DATABASE_URL",
    MYSQL_PASSWORD: "primary:MYSQL_PASSWORD",
  },
},
```

The runtime file holds `DATABASE_URL` (`mysql://…@127.0.0.1:<port>/<database>`),
`MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_DATABASE`, `MYSQL_USER` and `MYSQL_PASSWORD`. A
mapped `mysql://` address must name `127.0.0.1`, `::1` or `localhost`.

## 3. Write your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include. `baseline draft` doesn't draft MySQL
rows yet, so write three files yourself:

- **The rows**, one JSON object per line. Write integers and `DECIMAL` values as strings,
  so large and exact numbers stay exact; dates and times as strings such as
  `2026-01-02 08:30:00.000`, read in UTC; `BINARY`, `VARBINARY`, `BLOB` and `BIT` values
  as base64; and `JSON` columns as JSON. A column you leave out takes its default, and
  MySQL fills generated columns itself:

  ```json
  {"table":"accounts","row":{"id":"1","email":"ada@example.test","balance":"120.50","created_at":"2026-01-02 08:30:00.000"}}
  {"table":"notes","row":{"id":"7","account_id":"1","body":"A first note"}}
  ```

- **The migration ledger**, which lists the migrations the rows already include, with
  each file's version and name.
- **The privacy policy** (`baseline.sanitizationPolicy`), with a KEEP, REPLACE or EXCLUDE
  decision for every table and column. MySQL has no schemas inside a database, so the
  policy names tables without one. See [Sanitization](sanitization.md).

Then create the baseline:

```bash
npx @rehearsal-db/core baseline create --records=rehearsal/records.ndjson --ledger=rehearsal/migration-ledger.json
```

Every table the ledger's migrations create must be in the policy. A table whose
`sourceRows` is `EXCLUDE` is restored empty. Each table's row count is checked after
every restore. Spatial columns aren't carried in baselines yet.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix, including a missing image.

## 5. Run a rehearsal

Add or pull in a new migration, then choose **Run a rehearsal** in the guide. It lists
the migrations it will apply. Read the list and confirm. Rehearsal recreates its private
database, replays the baseline's migrations, loads the rows, applies your new
migrations, checks the database and runs your tests. It ends with one line:

```text
✓ Rehearsed 1 migration · proof passed (npm test) · 17.6s
```

In scripts, `npx @rehearsal-db/core candidates` lists the waiting migrations and their
digest, and `npx @rehearsal-db/core run --confirm-candidates=<digest>` rehearses exactly
that list.

## When a migration fails

MySQL commits every `CREATE`, `ALTER` and `DROP` as it runs, so unlike PostgreSQL and
SQLite it can't roll a failed file back: the statements before the error stay applied.
Rehearsal names the file and line, and marks the sandbox as holding part of it:

```text
Rehearsal stopped: 20260201000000_add_tags.sql failed at line 2 (migration 1 of 1 for primary). The migration references a table that is unavailable in this schema.
```

Until `rehearsal reset` recreates the sandbox from the baseline, `migrate` and `verify`
refuse it. `rehearsal run` resets first, so after fixing the file you can run again.
Rehearsal never retries a file or edits your SQL. The database's own error line, which
can hold values, is shown only with `--debug` and is otherwise kept in the private run
result.

Each migration file gets up to 120 seconds, and with Drizzle Kit each section of a file
does. A file still running then is stopped, the run fails, and the sandbox is marked as
holding part of it, the same as a failed file. From Core 2.21.0,
the failure names the file and the budget:

```text
Rehearsal stopped: 20260201000000_backfill_totals.sql ran past its 120-second budget and was stopped (migration 1 of 1 for primary).
```

Check that file for a statement that runs for a long time or waits on a lock. The run
exits 6, a candidate migration failure, like a file the database refused. If the file
normally finishes quickly, the container engine may be short of memory or CPU, and
`docker stats --no-stream` shows what is using it. Core 2.20.0 reports the same stop as
a local command that failed or was interrupted, without naming the file.

If the baseline's own rows can't be loaded, for example because a row names a parent that
isn't in the baseline, `reset` names the table and the foreign key, removes the sandbox
and asks you to fix the records and create the baseline again.

## Prisma and Drizzle migrations

From Core 2.21.0, Rehearsal also reads the migrations Prisma
Migrate and Drizzle Kit write for MySQL, on MySQL and on MariaDB. Rehearsal applies
their SQL itself, and neither tool runs. It also writes each tool's own history rows,
so `prisma migrate deploy` or Drizzle's `migrate()` pointed at the sandbox finds nothing
left to apply.

Set `migrationFormat` beside `migrationDirectory`. `setup --target=mysql` writes both
when your Prisma schema names the `mysql` provider, or your `drizzle.config.*` names the
`mysql` dialect:

```js
mysql: {
  migrationDirectory: "prisma/migrations",
  migrationFormat: { kind: "prisma" },
  // ...
},
```

- **Prisma Migrate.** Each folder in the migrations folder is one migration, applied in
  name order, with its SQL in `migration.sql`. `migration_lock.toml` must name
  `provider = "mysql"`, which MariaDB projects use too. The folder numbers need the same
  number of digits, as `prisma migrate dev` writes them. Each applied folder gets a
  `_prisma_migrations` row whose checksum is the SHA-256 of its `migration.sql`.
- **Drizzle Kit.** `meta/_journal.json` lists the migrations and must name the `mysql`
  dialect. Each `<tag>.sql` file is sent one section at a time, split at
  `--> statement-breakpoint`, as drizzle-orm's migrator sends it, and a failure is
  reported at its line in the file. Each applied file gets an `__drizzle_migrations` row
  with the file's SHA-256 and the journal's `when`. The tags must sort in journal order,
  as drizzle-kit's default number prefix keeps them, and the files must be UTF-8.
- **The migration ledger.** List each migration as Rehearsal names it. For Prisma, the
  version is the folder's number, padded to 14 digits, and the name is the rest of the
  folder name: `20260101000000_init` is version `20260101000000`, name `init`. For
  Drizzle, the version is the journal entry's `when`, padded to 14 digits, and the name
  is its tag: `0000_init` with `when` 1767225600000 is version `01767225600000`, name
  `0000_init`.
- **Sample data.** Leave `_prisma_migrations` and `__drizzle_migrations` out of your
  privacy policy and sample rows. Rehearsal writes those rows itself on every reset.
- **One statement per section.** Drizzle's migrator sends each section as one
  statement, so a section that holds two fails there. Rehearsal runs both, so keep each
  statement in its own section, as `drizzle-kit generate` does.

A failed file gets no history row in either table, and the sandbox refuses further
migrations until `rehearsal reset`. A baseline records which format it was made with,
and a rehearsal refuses one made with another.

## Knex migrations

From Core 2.21.0, Rehearsal also rehearses Knex migrations on
MySQL and on MariaDB. Knex migrations are JavaScript, so Rehearsal doesn't apply them
itself. Knex's own `migrate.latest()` runs them inside a locked-down Docker container
that can reach only Rehearsal's private database. The [Knex walkthrough](knex.md)
describes that worker; this section covers what differs on MySQL and MariaDB.

You need Node.js, Docker and the database image [as above](#what-you-need), plus:

- **The worker's Node.js image**, downloaded once:

  ```bash
  docker pull node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
  ```

- **These exact packages installed in your project**: `knex` 3.3.0 and `mysql2` 3.25.0.
  Knex's `mysql2` client serves MariaDB too.
- **Your migrations as `.cjs` files** directly in one folder, with plain ASCII names, and
  Knex's default `knex_migrations` table.
- **macOS, Linux or WSL 2.**

From the first Core release after 2.21.0, `setup --target=mysql` or `--target=mariadb`
writes these settings when `package.json` lists `knex`, unless it lists another
database's driver without `mysql2`. `migrationDirectory` is the first of `migrations`,
`database/migrations` and `db/migrations` that holds `.cjs` files. The settings are
active only when both packages are installed at these exact versions; otherwise setup
leaves `migrationTool` commented out with a `CHECK` note that says what to change. On
Core 2.21.0, add `migrationTool` to the block yourself, and point `migrationDirectory`
at the folder of `.cjs` files:

```js
mysql: {
  migrationDirectory: "migrations",
  migrationTool: {
    kind: "knex",
    version: "3.3.0",
    driver: "mysql2",
    driverVersion: "3.25.0",
    packageDirectory: "node_modules/knex",
    driverPackageDirectory: "node_modules/mysql2",
  },
  // ...
},
```

A MariaDB project puts the same `migrationTool` in its `mariadb` block.

### The baseline for a Knex project

Write the rows and the privacy policy as in
[step 3](#3-write-your-sample-data). Three things differ:

- **The cutoff.** The policy's `migrationCutoff` names the newest migration your real
  database already has, by file name:

  ```json
  "migrationCutoff": { "kind": "knex", "name": "20260101000000_create_library.cjs" }
  ```

- **The migration ledger.** It is the rows of your real database's `knex_migrations`
  table, through the cutoff's migration, as one JSON array:

  ```json
  [
    {
      "id": 1,
      "name": "20260101000000_create_library.cjs",
      "batch": 1,
      "migration_time": "2026-01-01 00:00:00+00"
    }
  ]
  ```

  This query prints that array, with its times in UTC. Run it with the client options
  `--batch --raw --skip-column-names` and save what it prints as the ledger file:

  ```sql
  SET SESSION time_zone = '+00:00';
  SET SESSION group_concat_max_len = 16777216;
  SELECT CONCAT('[', GROUP_CONCAT(JSON_OBJECT('id', id, 'name', name, 'batch', batch,
    'migration_time', DATE_FORMAT(migration_time, '%Y-%m-%d %H:%i:%s+00'))
    ORDER BY id SEPARATOR ','), ']')
  FROM knex_migrations;
  ```

- **Knex's own tables.** Leave `knex_migrations` and `knex_migrations_lock` out of your
  privacy policy and sample rows. Knex fills them when Rehearsal replays the baseline's
  migrations.

Knex records no checksum of the files it applied. A baseline locks the migration files
as they are today, so it can't prove which code ran in the past, and `baseline create`
says so.

### What a rehearsal does with Knex

A reset replays the baseline's own copies of its migrations with Knex in the worker,
then loads your sample rows. A run then applies the waiting migrations the same way and
checks that `knex_migrations` lists exactly the files you confirmed.

- **Knex's settings are fixed.** Rehearsal never loads your `knexfile`. The worker runs
  Knex with the `mysql2` client, one connection, the `knex_migrations` table and the
  `.cjs` files in `migrationDirectory`. Connection options from your `knexfile`, such
  as `multipleStatements`, `timezone` or `charset`, don't apply. A `knex.raw()` call
  that holds two statements fails, as it does with mysql2's own defaults.
- **Migrations run as their own account.** Rehearsal creates one account for migration
  code, with every privilege on the sandbox's one database and nothing else. It opens
  the account for each step and locks it afterwards. The account can't see another
  database, create accounts, change server settings or read and write server files, so
  a migration that needs administrator rights fails; there's no fallback that grants
  them.
- **Views, triggers and routines belong to that account.** A migration that names
  another account as `DEFINER` is refused by the server with error 1227. What the
  account created keeps working for your app after the account is locked.
- **The administrator never touches what migrations made.** The same account reads
  `knex_migrations` and loads the sample rows, so a view, trigger or function a
  migration left behind never runs with the administrator's rights.
- **Time limits.** Each step gets up to 120 seconds: replaying the baseline's
  migrations, loading the sample rows, and applying the waiting migrations, all of them
  together. Sample rows that take longer to load are refused with a message that says
  so.

### When a Knex migration fails

Knex wraps the waiting migrations in a transaction, but MySQL and MariaDB commit every
`CREATE`, `ALTER` and `DROP` as it runs. The migrations and statements before the error
stay applied, and the result doesn't name a file:

```text
Rehearsal stopped: The local Rehearsal run operation did not complete.
Actual: Error: The confirmed candidate native migration failed (Knex migrate, exit 1). SQL, credentials and provider output are withheld.
```

Rehearsal stops the sandbox and keeps its data. `start`, `verify` and `migrate` refuse
it until `rehearsal reset` recreates it from the baseline. `rehearsal run` resets first,
so after fixing the migration you can run again. Rehearsal never retries a migration,
unlocks Knex's lock table or runs `down`.

## TypeORM migrations

From Core 2.21.0, Rehearsal also rehearses TypeORM migrations on
MySQL and on MariaDB. TypeORM migrations are classes your build compiles to JavaScript,
so Rehearsal doesn't apply them itself. TypeORM's own `runMigrations()` runs the built
files inside a locked-down Docker container that can reach only Rehearsal's private
database. The [TypeORM walkthrough](typeorm.md) describes that worker and the build
step; this section covers what differs on MySQL and MariaDB.

You need Node.js, Docker and the database image [as above](#what-you-need), plus:

- **The worker's Node.js image**, downloaded once. Knex migrations use the same one:

  ```bash
  docker pull node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
  ```

- **These exact packages installed in your project**: `typeorm` 1.1.4 or 0.3.31, and
  `mysql2` 3.25.0. TypeORM uses `mysql2` for MariaDB too.
- **Your migrations built to JavaScript**, directly in one folder such as
  `dist/migrations`. Rehearsal never loads `.ts` files. Keep the names TypeORM gives
  them: the class `CreateLibrary1767225600000` builds to
  `1767225600000-CreateLibrary.js`. One migration class per file.
- **Migrations that import only `typeorm` and files in their own folder.** A migration
  that imports your entities or another package is refused before it runs.
- **TypeORM's default `migrations` table.**
- **macOS, Linux or WSL 2.**

From the first Core release after 2.21.0, `setup --target=mysql` or `--target=mariadb`
writes these settings when `package.json` lists `typeorm`, unless it lists another
database's driver without `mysql2`. It looks for the built migrations in the same
folders as [for PostgreSQL](configuration.md#migration-tool-detection) and sets
`version` to the TypeORM release you have installed. If it finds only `.ts` migrations,
or another TypeORM or mysql2 version, it leaves `migrationTool` commented out with a
`CHECK` note that says what to change. On Core 2.21.0, add `migrationTool` to the block
yourself, set `version` to the TypeORM release you have installed, and point
`migrationDirectory` at the folder your build writes:

```js
mysql: {
  migrationDirectory: "dist/migrations",
  migrationTool: {
    kind: "typeorm",
    version: "1.1.4",
    driver: "mysql2",
    driverVersion: "3.25.0",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/mysql2",
  },
  // ...
},
```

A MariaDB project puts the same `migrationTool` in its `mariadb` block. Build again
whenever you add or change a migration: Rehearsal runs what the build wrote, not your
sources.

### The baseline for a TypeORM project

Write the rows and the privacy policy as in
[step 3](#3-write-your-sample-data). Three things differ:

- **The cutoff.** The policy's `migrationCutoff` names the newest migration your real
  database already has, by its built file's name:

  ```json
  "migrationCutoff": { "kind": "typeorm", "name": "1767225600000-CreateLibrary.js" }
  ```

- **The migration ledger.** It is the rows of your real database's `migrations` table,
  through the cutoff's migration, as one JSON array. Write each `timestamp` as a
  string:

  ```json
  [
    {
      "id": 1,
      "timestamp": "1767225600000",
      "name": "CreateLibrary1767225600000"
    }
  ]
  ```

  This query prints that array. Run it with the client options
  `--batch --raw --skip-column-names` and save what it prints as the ledger file:

  ```sql
  SET SESSION group_concat_max_len = 16777216;
  SELECT CONCAT('[', GROUP_CONCAT(JSON_OBJECT('id', id,
    'timestamp', CAST(`timestamp` AS CHAR), 'name', name)
    ORDER BY id SEPARATOR ','), ']')
  FROM migrations;
  ```

- **TypeORM's own table.** Leave `migrations` out of your privacy policy and sample
  rows. TypeORM fills it when Rehearsal replays the baseline's migrations.

TypeORM records no checksum of the files it applied. A baseline locks the built files
as they are today, so it can't prove which code ran in the past, and `baseline create`
says so. `baseline draft`, which drafts a TypeORM baseline on PostgreSQL, doesn't work
on MySQL or MariaDB yet.

### What a rehearsal does with TypeORM

A reset replays the baseline's own copies of its migrations with TypeORM in the worker,
then loads your sample rows. A run then applies the waiting migrations the same way and
checks that `migrations` lists exactly the files you confirmed.

- **TypeORM's settings are fixed.** Rehearsal never loads your data source file,
  `ormconfig`, your entities or your `.env` files. The worker builds its own data
  source: TypeORM's `mysql` type on MySQL and its `mariadb` type on MariaDB, the
  `mysql2` package, one connection, no entities, the `migrations` table and the built
  files in `migrationDirectory`. Options from your data source, such as
  `multipleStatements`, `timezone` or `charset`, don't apply. A `queryRunner.query()`
  call that holds two statements fails, as it does with mysql2's own defaults.
- **One transaction mode.** The waiting migrations run with TypeORM's
  `transaction: "all"`, and a migration that sets its own `transaction` property is
  refused.
- **Later migrations need newer timestamps** than the newest one in your baseline.
  TypeORM would run an older one out of order; Rehearsal refuses instead.
- **Migrations run as their own account**, the one Knex migrations get. It holds every
  privilege on the sandbox's one database and nothing else, the views, triggers and
  routines a migration creates belong to it, and naming another account as `DEFINER`
  is refused with error 1227. The same account reads `migrations` and loads the sample
  rows, so the administrator never touches what migrations made.
  [What a rehearsal does with Knex](#what-a-rehearsal-does-with-knex) describes it.
- **Time limits.** Each step gets up to 120 seconds: replaying the baseline's
  migrations, loading the sample rows, and applying the waiting migrations, all of them
  together.

### When a TypeORM migration fails

TypeORM wraps the waiting migrations in one transaction, and on PostgreSQL a failure
rolls all of them back. MySQL and MariaDB commit every `CREATE`, `ALTER` and `DROP` as
it runs, so here the migrations and statements before the error stay applied. The
result doesn't name a file:

```text
Rehearsal stopped: The local Rehearsal run operation did not complete.
Actual: Error: The confirmed candidate native migration failed (TypeORM migration:run, exit 1). SQL, credentials and provider output are withheld.
```

Rehearsal stops the sandbox and keeps its data. `start`, `verify` and `migrate` refuse
it until `rehearsal reset` recreates it from the baseline. `rehearsal run` resets first,
so after fixing the migration and building again you can run again. Rehearsal never
retries a migration or runs `migration:revert`.

## Good to know

- Rehearsal runs the pinned image without pulling it and publishes the database only on
  your own computer (`127.0.0.1`). It creates fresh random passwords for the app user and
  for `root`, keeps them in files only you can read and never prints them.
- The server runs with no scheduled events, no file import or export, no binary log and
  no performance schema, in UTC, with `utf8mb4`.
- It manages only the container and volume it created for this project, by their label.
  `rehearsal stop` stops the container and keeps its data; `discard` removes both.
- Pressing Ctrl-C during a reset or run removes the half-built container and volume
  before Rehearsal exits.
- Triggers are dropped while the rows load and recreated afterwards, so they don't fire
  during a restore. Their definitions are checked afterwards, and so is every foreign key.
- Editing a migration the baseline already includes is refused by `candidates`,
  `migrate` and `verify`. Make a new baseline instead.

## MariaDB

MariaDB 11.8 runs through the same steps with `mariadb` in place of `mysql`. It is a
separate target, not a MySQL alias: Rehearsal never guesses it from your files, and a
baseline made on one engine is refused by the other, so make a MariaDB baseline for a
MariaDB project.

- **The image.** Download the build Rehearsal pins once:

  ```bash
  docker pull mariadb:11.8@sha256:2b25eed044d8a905fc485627cd479a424b44561ae5f5a39b63cc3e89edbb20d8
  ```

- **The settings.** Preview them with `npx @rehearsal-db/core setup --target=mariadb`, or
  choose **MariaDB** in the guide. The block is named `mariadb` and takes the settings in
  [step 2](#2-create-your-settings-file), with MariaDB's defaults:

  ```js
  mariadb: {
    migrationDirectory: "database/migrations",
    runtimeWorkdir: ".rehearsal/runtime",
    database: "app",
    user: "rehearsal",
    // sqlMode: "STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION",
    // collation: "utf8mb4_uca1400_ai_ci",
  },
  runtime: {
    target: "mariadb",
    // ...
  },
  ```

  `sqlMode` takes MariaDB 11.8's modes. Modes that switch MariaDB to another database's
  dialect, such as `ORACLE` or `MSSQL`, are refused. `projectId` may be up to 50
  characters.

- **Your app's variables.** They are the same as for MySQL: `DATABASE_URL` is a
  `mysql://` address, and the separate values are named `MYSQL_HOST`, `MYSQL_PORT`,
  `MYSQL_DATABASE`, `MYSQL_USER` and `MYSQL_PASSWORD`.
- **Sample rows.** Write them as for MySQL. `JSON` columns, which MariaDB stores as
  checked text, are still written as JSON. `UUID`, `INET4` and `INET6` columns are
  written as their text form, such as `"192.0.2.1"`.
- **Failures.** A failed file is reported the same way, and MariaDB also keeps the
  statements that ran before the error. MariaDB's error numbers sometimes differ from
  MySQL's: an unknown column type is `ERROR 4161 (HY000)` rather than a syntax error.
- **The server.** It runs with the same protections. MariaDB's `secure_file_priv` has no
  value that turns file import and export off, so Rehearsal points it at an empty folder
  the database can't write to; `SELECT ... INTO OUTFILE` and `LOAD DATA` are refused.

## Not supported yet

- The Prisma and Drizzle commands themselves: Rehearsal applies their migration files,
  but `prisma migrate dev`, `db push` and `drizzle-kit push` don't run.
- For Knex: TypeScript or ES module migrations, a custom table name or migration
  source, and `down` migrations.
- For TypeORM: `.ts` migrations, a custom table name, other transaction modes,
  `migration:revert` and entity `synchronize`.
- `baseline draft`, and preparing a baseline from a production source (`preparation`).
- Runtime and identity policies, project runtime adapters, the restore cache and
  measured capacity admission.
- Migration impact measurements and spatial columns.

## Official documentation

- [MySQL 8.4 Reference Manual](https://dev.mysql.com/doc/refman/8.4/en/)
- [Server SQL modes](https://dev.mysql.com/doc/refman/8.4/en/sql-mode.html)
- [Statements that cause an implicit commit](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html)
- [The `mysql` Docker image](https://hub.docker.com/_/mysql)
- [MariaDB 11.8 changes and improvements](https://mariadb.com/docs/release-notes/community-server/11.8/what-is-mariadb-118)
- [MariaDB SQL_MODE](https://mariadb.com/docs/server/server-management/variables-and-modes/sql_mode)
- [The `mariadb` Docker image](https://hub.docker.com/_/mariadb)
- [Prisma Migrate: migration histories](https://www.prisma.io/docs/orm/prisma-migrate/understanding-prisma-migrate/migration-histories)
- [Drizzle Kit migrations](https://orm.drizzle.team/docs/migrations)
- [Knex migrations](https://knexjs.org/guide/migrations.html)
- [Executing and reverting TypeORM migrations](https://typeorm.io/docs/migrations/executing/)
- [Get Docker](https://docs.docker.com/get-started/get-docker/)

## Rehearsal reference

- [Configuration: database runtime](configuration.md#mysql) and [MariaDB](configuration.md#mariadb)
- [Knex configuration, isolation and limits](configuration.md#knex-on-mysql-and-mariadb)
- [TypeORM configuration and limits](configuration.md#typeorm-on-mysql-and-mariadb)
- [Baselines](baselines.md)
- [Run results](commands.md#run-results)

## Where to next?

- **[Rehearse every pull request](ci.md)** — The GitHub Action runs this same rehearsal in CI.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
