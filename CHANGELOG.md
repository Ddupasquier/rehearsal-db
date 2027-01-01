# Changelog

All notable Rehearsal package changes are documented here. The format follows Keep
a Changelog, and published versions follow Semantic Versioning.

## [Unreleased]

### Added

- `candidates proofs` asks Claude to draft read-only SQL checks for the pending
  migrations, with your own API key and only after you confirm the exact text. It sends
  the migrations' filenames, SQL and database engine, prints the draft, and adds or runs
  nothing. See
  [Draft proof checks with Claude](https://ddupasquier.github.io/rehearsal-db/commands/#draft-proof-checks-with-claude).

### Fixed

- A refused `cleanup --write` reports `configuration_invalid` (exit `2`) with its own
  code, where it reported an internal failure (exit `10`) or, for a changed Docker
  endpoint, a runtime dependency failure (exit `9`): `CLEANUP_CONFIRMATION_MISMATCH`
  for a missing, wrong or outdated `--confirm-cleanup` digest, and
  `CLEANUP_TARGETS_CHANGED` when what the preview selected changed before or during the
  cleanup. Six refusals of the identity commands report `configuration_invalid` with
  their own codes too: `IDENTITY_SANDBOX_MISSING`, `IDENTITY_MATCHER_REQUIRED`,
  `IDENTITY_VARIABLE_UNSET` (which exited `9`), `IDENTITY_USER_NOT_FOUND`,
  `IDENTITY_NAME_TAKEN` and `IDENTITY_MATCH_MISMATCH`. Each suggests its next step
  instead of `rehearsal doctor`, and the sentences are unchanged. See
  [Clean up disk space](https://ddupasquier.github.io/rehearsal-db/commands/#clean-up-disk-space).
- Capacity admission no longer refuses every run while the engine's running count
  disagrees with its container list. When the engine's total matches the complete list,
  Rehearsal measures the containers the list shows as running and counts the higher
  number against `maximumRunningContainers`; otherwise the refusal names both counts. See
  [Measured capacity admission](https://ddupasquier.github.io/rehearsal-db/configuration/#measured-capacity-admission).

## [2.22.1] - 2026-12-31

### Fixed

- With `--json`, `result explain`, `doctor explain` and `candidates review` report
  `apiKeyPresent` as `true` or `false`, and `inputTokens` and `outputTokens` as numbers
  or `null`, instead of `[REDACTED]`. Every other field whose name holds `key` or
  `token` stays masked.
- `status` reports `verifiedRuntimeAvailable: false` while a migration tool's failed or
  interrupted run keeps the PostgreSQL, MySQL or MariaDB volume and its failure
  receipt. `start`, `verify` and `migrate` refuse that sandbox until `reset`, but status
  reported it verified, so an editor could offer to open a sandbox that `start` then
  refused. The status JSON adds `migrationFailureKept`, `true` in that state, and the
  text output says to run `rehearsal reset`. See the
  [machine-readable contract](https://ddupasquier.github.io/rehearsal-db/commands/#machine-readable-contract).
- `baseline draft --config=<file>` for a config other than the default, such as a
  dependent database's, writes its records and ledger to a folder named after that config
  file: `--config=rehearsal.publication.config.mjs` writes to `rehearsal/publication/`.
  Before, every config's draft used `rehearsal/synthetic-data.ndjson` and
  `rehearsal/migration-ledger.json` (`rehearsal/synthetic.sqlite` and
  `rehearsal/sqlite-ledger.json` for SQLite), so a second database's draft was refused
  while the first one's files were there. The `baseline create` command the draft prints
  now names its config, so it runs as printed; before, it acted on the default config.
  The default config keeps its paths. The guided baseline step lists the session
  config's own files first. See
  [Drafts for another config](https://ddupasquier.github.io/rehearsal-db/baselines/#drafts-for-another-config).

### Maintenance

- The PostgreSQL fixture's application-session check gives `rehearsal open` up to 120
  seconds to start and verify the database runtime before SANDBOX READY, then 30 seconds
  for the application to answer. On a slow WSL2 runner the runtime steps alone used most
  of the old single 30-second limit. A failure now says whether SANDBOX READY appeared
  and how long the check waited. Product behavior is unchanged.

## [2.22.0] - 2026-12-30

### Added

- `setup --target=mysql` and `--target=mariadb` write the Knex or TypeORM settings when
  `package.json` lists `knex` or `typeorm`, unless it lists another database's driver
  without `mysql2`: `migrationTool` with mysql2 3.25.0, and `migrationDirectory` set to
  the first folder of `.cjs` Knex migrations or of built TypeORM migrations, found as for
  PostgreSQL. The settings are active only when the packages are installed at the exact
  versions Rehearsal supports; otherwise `migrationTool` stays commented out with a
  `CHECK` note that says what to change. With more than one of Knex, TypeORM and Prisma
  or Drizzle files, setup writes none of them and names them all. See
  [Knex migrations](https://ddupasquier.github.io/rehearsal-db/mysql/#knex-migrations)
  and [TypeORM migrations](https://ddupasquier.github.io/rehearsal-db/mysql/#typeorm-migrations).

### Fixed

- The setup summary for MySQL and MariaDB reports only the settings it writes. Before, a
  project with Knex and the pg driver showed "Migration tool: Knex, supported versions
  installed; settings added" although the MySQL settings name plain SQL files. The
  summary now also names the Prisma or Drizzle format setup writes.

## [2.21.0] - 2026-12-29

### Added

- MySQL and MariaDB projects can rehearse Prisma Migrate and Drizzle Kit migrations
  with `migrationFormat: { kind: "prisma" }` or `{ kind: "drizzle" }` in the `mysql`
  or `mariadb` block. Rehearsal applies their SQL itself, with no tool binary, and
  writes each tool's own history: `_prisma_migrations` rows with the SHA-256 of each
  folder's `migration.sql`, or `__drizzle_migrations` rows with each file's SHA-256 and
  the journal's `when`, so the tool finds nothing left to apply. Drizzle files are sent
  one section at a time and a failure is reported at its line in the file. Before any
  SQL, a Prisma lock that names another provider, a Drizzle journal without the `mysql`
  dialect, folders or tags that don't sort in the tool's order, an empty Drizzle section
  and a Drizzle file that isn't UTF-8 are refused. `setup --target=mysql` and
  `--target=mariadb` write the setting for a `mysql` provider schema or a `mysql`
  dialect config. A baseline records the format, and a rehearsal refuses one made with
  another. See
  [Prisma and Drizzle migrations](https://ddupasquier.github.io/rehearsal-db/mysql/#prisma-and-drizzle-migrations).
- SQLite projects that apply their Drizzle migrations with better-sqlite3 can rehearse
  them that way. `migrationFormat: { kind: "drizzle", driver: "better-sqlite3" }` keeps
  foreign keys on while the files run, as drizzle-orm 0.45.4's better-sqlite3 migrator
  does; without `driver`, a rehearsal still follows the libsql migrator, which turns
  them off. With the driver, the table rebuild drizzle-kit writes stops at its
  `DROP TABLE` when rows in another table refer to the table, with the new reason
  `foreign-key-enforced`. When the foreign key says `ON DELETE cascade` or `set null`,
  the rebuild deletes those rows or clears their keys, as it would on your database. A
  run SQLite won't commit because of a deferred foreign key is refused with
  `foreign-key-commit`. `setup` and `init` write the driver when `package.json` lists
  `better-sqlite3` and not `@libsql/client`, and add a CHECK note when it lists both.
  See [SQLite projects](https://ddupasquier.github.io/rehearsal-db/drizzle/#sqlite-projects).
- MySQL and MariaDB projects can rehearse their own Knex migrations with a
  `migrationTool` block for Knex 3.3.0 and mysql2 3.25.0 in the `mysql` or `mariadb`
  block. Knex's `migrate.latest()` runs them in the isolated worker, which has no
  network and reaches only the sandbox, signed in as an account that holds rights on
  the sandbox's one database and nothing else. The same account reads `knex_migrations`
  and loads the baseline's rows, so nothing a migration created runs with administrator
  rights. Rehearsal never loads the project's knexfile. These engines can't roll a
  failed migration back, so a failed run keeps the sandbox stopped until `reset`, and
  `run` resets first. The baseline, format 10, is made with `baseline create` from
  sample rows and the rows of the source's `knex_migrations` table; `setup` doesn't
  write the block yet. See
  [Knex migrations](https://ddupasquier.github.io/rehearsal-db/mysql/#knex-migrations).
- MySQL and MariaDB projects can rehearse their own TypeORM migrations with a
  `migrationTool` block for TypeORM 1.1.4 or 0.3.31 and mysql2 3.25.0 in the `mysql` or
  `mariadb` block. TypeORM's `runMigrations()` runs the built JavaScript files in the
  isolated worker, signed in as the restricted account Knex migrations use. That account
  also reads TypeORM's `migrations` table and loads the baseline's rows, so nothing a
  migration created runs with administrator rights. Rehearsal never loads the project's
  data source file, `ormconfig` or `.env`. These engines can't roll a failed migration
  back, so unlike on PostgreSQL a failed run keeps what it applied, and the sandbox
  stays stopped until `reset`; `run` resets first. The baseline, format 11, is made with
  `baseline create` from sample rows and the rows of the source's `migrations` table;
  `setup` doesn't write the block yet. See
  [TypeORM migrations](https://ddupasquier.github.io/rehearsal-db/mysql/#typeorm-migrations).

### Fixed

- `doctor` writes a count of one in the singular: "1 table classification", "1 row"
  and "1 candidate". Before, its sanitization policy, baseline integrity and migration
  history lines kept the plural, as in "1 rows".
- A migration file still running when its 120-second budget ends is reported as that
  file's failure, on PostgreSQL, MySQL and MariaDB: "20260201000000_backfill_totals.sql
  ran past its 120-second budget and was stopped (migration 1 of 1 for primary)". `run`
  and `migrate` exit 6 (candidate migration failure), or 4 for one of the baseline's own
  files, and the suggestions say to check the file for statements that run for a long
  time or, on MySQL and MariaDB, wait on a lock. JSON output adds
  `error.context.migrationTimeout` and names the file in `error.context.failedMigration`.
  Before, `run` exited 9 (runtime dependency failure) and pointed at a resource shortage,
  and `migrate` exited 6 without naming the file. What happens to the sandbox is
  unchanged, and a client that is killed or lost for another reason is still a runtime
  dependency failure. See
  [A migration ran past its 120-second budget](https://ddupasquier.github.io/rehearsal-db/troubleshooting/#a-migration-ran-past-its-120-second-budget).

## [2.20.0] - 2026-12-28

### Added

- MySQL 8.4 projects can rehearse plain SQL migrations with `runtime.target: "mysql"`
  and a `mysql` block. Rehearsal runs one disposable container per project from the
  official `mysql:8.4` image, pinned by digest and never pulled, published only on
  `127.0.0.1`, with no scheduled events, file import or export, binary log or
  performance schema. The app user has rights on its one database, and both passwords
  are generated per runtime and kept in owner-only files. `setup --target=mysql` and
  the guide's MySQL choice draft the block; `sqlMode`, `collation` and `bufferPoolMiB`
  are settings, and a baseline, now format 9, records the `sql_mode` and collation and
  refuses a server that differs. Reset replays the baseline's migrations and loads its
  rows with triggers dropped and recreated, then checks every foreign key, trigger
  definition and row count. MySQL commits DDL statement by statement, so a failed file
  leaves part of itself applied: Rehearsal names the file and line, keeps a dirty
  receipt and refuses `migrate` and `verify` until `reset` recreates the sandbox. The
  PostgreSQL and Supabase targets refuse a MySQL baseline. `baseline draft`, source
  preparation, runtime and identity policies, runtime adapters, the restore cache,
  capacity admission and migration tools on MySQL aren't supported yet. See
  the [MySQL walkthrough](https://ddupasquier.github.io/rehearsal-db/mysql/).
- MariaDB 11.8 projects can rehearse plain SQL migrations with
  `runtime.target: "mariadb"` and a `mariadb` block that takes the same settings as
  `mysql`, with MariaDB's defaults. It runs the official `mariadb:11.8` image, pinned
  by digest and never pulled, through the MySQL driver with the same protections;
  file import and export are confined to an empty folder the server can't write, and
  the client never echoes a failed statement. `UUID`, `INET4` and `INET6` columns are
  carried as text, and `JSON` columns as checked text. MariaDB is its own target: it is
  never inferred from a project's files, `setup --target=mariadb` and the guide's
  MariaDB choice draft the block, and the MySQL and MariaDB targets each refuse the
  other's baseline by name. The app gets the same `mysql://` URL and `MYSQL_*`
  variables. See [MariaDB](https://ddupasquier.github.io/rehearsal-db/mysql/#mariadb).

### Fixed

- Pressing Ctrl-C during a container `reset`, `run` or `migrate` is reported as a
  cancellation. The runtime manager no longer reads the terminal the CLI owns,
  so it can't take the keypress first and leave the CLI reporting an internal failure.

## [2.19.0] - 2026-12-27

### Added

- SQLite projects can rehearse Cloudflare D1 migrations by setting
  `sqlite.migrationFormat: { kind: "d1" }` and pointing `sqlite.sourceDatabase` at the
  local D1 file wrangler keeps under `.wrangler/state/v3/d1/`. Rehearsal reads the
  folder as wrangler 4.177.0 does with its default settings, runs each numbered file in
  the SQLite sandbox's single transaction and inserts its name into wrangler's own
  `d1_migrations` table, created with wrangler's text when the file has none. A `.sql`
  file without a leading number, two files with one number, numbers of different widths
  and a number over 14 digits are refused by name with `D1_MIGRATION_UNREADABLE`.
  `baseline create` refuses records whose `d1_migrations` names differ from the ledger,
  and `verify` checks the rows after every rehearsal. Rehearsal never runs wrangler or
  contacts Cloudflare. `setup` and `init` recognize a `wrangler.json`, `wrangler.jsonc`
  or `wrangler.toml` that declares `d1_databases`, read as text, and write the SQLite
  target, the binding's `migrations_dir`, the D1 format and the local D1 file, with a
  CHECK note when a rehearsal would refuse the settings. See the
  [D1 walkthrough](https://ddupasquier.github.io/rehearsal-db/d1/).

- SQLite projects can rehearse Drizzle Kit migrations by setting
  `sqlite.migrationFormat: { kind: "drizzle" }`. Rehearsal reads `meta/_journal.json`
  and the SQL files as drizzle-orm 0.45.4's migrator does, runs each
  `--> statement-breakpoint` section as one statement in the SQLite sandbox's single
  transaction and records each file's SHA-256 and journal `when` in Drizzle's own
  `__drizzle_migrations` table, created with drizzle-orm's text when the file has none.
  A missing journal or file, an unlisted `.sql` file, a repeated tag and a `when` no
  later than the entry before are refused by name with `DRIZZLE_MIGRATION_UNREADABLE`,
  and a section with more than one statement, or none, with reason `section-statements`:
  drizzle-orm's libsql driver would run only its first statement. Foreign keys are off
  while the migrations run, as with drizzle-orm's libsql migrator, so drizzle-kit's
  table rebuilds and their `PRAGMA foreign_keys=OFF;` and `ON;` sections work; once each
  file has run, a row that refers to a missing row is refused with reason
  `foreign-key-check`. `baseline create`
  refuses records whose rows differ from the ledger's files, and `verify` checks them
  after every rehearsal. A local libSQL or Turso file works as a SQLite file; a remote
  `libsql://` database is never read. `setup` and `init` recognize a `drizzle.config.*`
  with the `sqlite` or `turso` dialect, read as text, and write the SQLite target, the
  `out` folder, the Drizzle format and the local `dbCredentials.url` file. See
  [SQLite projects](https://ddupasquier.github.io/rehearsal-db/drizzle/#sqlite-projects).
- SQLite projects can rehearse Prisma Migrate migrations by setting
  `sqlite.migrationFormat: { kind: "prisma" }`. Rehearsal reads each folder's
  `migration.sql` in name order, as Prisma 7.10.1's `migrate deploy` does, runs every
  waiting migration in the SQLite sandbox's single transaction and records a finished row
  with the folder name and the file's SHA-256 in Prisma's own `_prisma_migrations` table,
  created with Prisma's text when the file has none. A folder without `migration.sql`, a
  folder name that isn't a number and a name, a number that doesn't increase in name
  order and a `migration_lock.toml` for another provider are refused by name with
  `PRISMA_MIGRATION_UNREADABLE`. Foreign keys are off while the migrations run, as around
  the table rebuilds Prisma writes, so a rebuild keeps the rows that refer to the table
  whatever their `ON DELETE` action; Rehearsal accepts exactly the rebuild's
  `defer_foreign_keys` and `foreign_keys` PRAGMAs and refuses with reason
  `foreign-key-check` a file that leaves a row referring to a missing row. `baseline
create` refuses records whose rows differ from the ledger's folders, including a failed
  migration that was never resolved, and `verify` checks them after every rehearsal.
  `setup` and `init` recognize a schema with `provider = "sqlite"`, read as text with
  `prisma.config.*`, and write the SQLite target, the migrations folder, the Prisma
  format and the local `file:` database. See
  [SQLite projects](https://ddupasquier.github.io/rehearsal-db/prisma-7/#sqlite-projects).

## [2.18.0] - 2026-12-26

### Added

- PostgreSQL projects can rehearse TypeORM migrations by setting
  `postgresql.migrationTool: { kind: "typeorm", ... }` with exact TypeORM 1.1.4 or
  0.3.31 and pg 8.23.1. Rehearsal runs the project's compiled JavaScript migrations, not
  `.ts` files, with TypeORM's own `runMigrations()` in the same isolated Docker worker
  Knex uses, through a data source Rehearsal builds itself: no data source file,
  `ormconfig`, entities or `.env` is read. A migration may import only `typeorm`,
  `node:` built-ins and files in its own folder. All waiting migrations run in one
  transaction, and TypeORM's `public.migrations` table is checked against the files by
  timestamp. `baseline create` records that history in baseline format 8, which older
  Core releases refuse. `baseline draft` runs TypeORM the same way to draft a first
  baseline. `setup`, `init` and `discover` find the built migrations folder and propose
  the settings for the installed release. The VS Code dashboard doesn't support TypeORM
  yet. See the
  [TypeORM walkthrough](https://ddupasquier.github.io/rehearsal-db/typeorm/).

## [2.17.0] - 2026-12-25

### Added

- PostgreSQL projects can rehearse dbmate migrations by setting
  `postgresql.migrationFormat: { kind: "dbmate" }`. Rehearsal reads each file as dbmate
  2.39.0 does and refuses one dbmate would refuse to parse. It runs only the up blocks,
  each in its own transaction unless its directive says `transaction:false`, records
  each version in dbmate's `schema_migrations` table and checks that table on `verify`.
  `baseline draft`, SQL Insights and impact review read only the up blocks. See the
  [dbmate walkthrough](https://ddupasquier.github.io/rehearsal-db/dbmate/).
- SQLite projects can rehearse dbmate migrations too, by setting
  `sqlite.migrationFormat: { kind: "dbmate" }`. Rehearsal runs only the up blocks, inside
  the SQLite sandbox's single transaction, and writes dbmate's own `schema_migrations`
  rows. `baseline create` refuses records whose dbmate rows differ from the migration
  ledger with `SQLITE_TOOL_HISTORY_MISMATCH`, `baseline draft` records the versions it
  applies, and `verify` checks the table. See
  [dbmate with SQLite](https://ddupasquier.github.io/rehearsal-db/dbmate/#sqlite-projects).
- PostgreSQL projects can rehearse golang-migrate migrations by setting
  `postgresql.migrationFormat: { kind: "golang-migrate" }`. Rehearsal reads the folder as
  golang-migrate 4.20.1 does, runs only the `.up.sql` files, each sent as one query, and
  keeps golang-migrate's one-row `schema_migrations` table, marked dirty before each file
  and clean after it. Files golang-migrate would read differently are refused by name
  before any SQL runs, and a failure names the file's own line when PostgreSQL reports a
  position. See the
  [golang-migrate walkthrough](https://ddupasquier.github.io/rehearsal-db/golang-migrate/).
- PostgreSQL projects can rehearse Flyway migrations by setting
  `postgresql.migrationFormat: { kind: "flyway" }`. Rehearsal reads the folder as Flyway
  13.15.0 does with its default settings, runs versioned SQL migrations statement by
  statement where Flyway splits them, inside one transaction unless a statement such as
  `create index concurrently` can't run in one, and writes Flyway's
  `flyway_schema_history` rows, checksums included, which `verify` checks. Repeatable,
  undo and baseline migrations, callbacks, placeholders and migrations Flyway would
  refuse are refused by name before any SQL runs. So is a candidate Flyway would hang on
  under its default transactional lock, such as one with `create index concurrently`,
  unless `transactionalLock: false` matches the project's
  `flyway.postgresql.transactional.lock=false`. See the
  [Flyway walkthrough](https://ddupasquier.github.io/rehearsal-db/flyway/).
- SQLite projects can rehearse Flyway migrations too, by setting
  `sqlite.migrationFormat: { kind: "flyway" }`. Rehearsal runs each versioned file inside
  the SQLite sandbox's single transaction and writes Flyway's own
  `flyway_schema_history` rows, created with the table and index text Flyway 13.15.0
  uses on SQLite. The same files Flyway would read differently are refused by name, and
  so is a placeholder. `baseline create` refuses records whose Flyway rows differ from
  the migration ledger or its current files' checksums with
  `SQLITE_TOOL_HISTORY_MISMATCH`, `baseline draft` writes the rows it applies, and
  `verify` checks them. golang-migrate stays PostgreSQL-only, because its official image
  has no SQLite driver; a SQLite `golang-migrate` format is refused with that reason. See
  [Flyway with SQLite](https://ddupasquier.github.io/rehearsal-db/flyway/#sqlite-projects).
- `setup` and `init`, and so **Set the stage** in the guide, recognize dbmate,
  golang-migrate and Flyway folders from their file names, and dbmate's `-- migrate:up`
  line, and draft `migrationDirectory` and `migrationFormat`. When a rehearsal would
  refuse the file names, the settings come with a CHECK note that gives the reason; when
  more than one tool or format is found, setup names them and adds none. `discover`
  reports the same result. Detection reads no tool configuration and follows no link.
  See
  [migration format detection](https://ddupasquier.github.io/rehearsal-db/configuration/#migration-format-detection).
- Beside a SQLite file, a dbmate or Flyway folder makes `setup` and `init` choose SQLite
  and draft `sqlite.migrationDirectory` and `sqlite.migrationFormat`, with a CHECK note
  when a SQLite rehearsal would refuse the file names. golang-migrate files, a
  PostgreSQL package or a migration tool keep setup on PostgreSQL. See
  [migration format detection](https://ddupasquier.github.io/rehearsal-db/configuration/#migration-format-detection).
- A migration that fails with SQLSTATE 25001 is explained: the statement can't run
  inside a transaction block, with how to run it on its own.

### Changed

- The npm description, the README and the documentation home page use one name and
  tagline: "Rehearsal: test database migrations before you deploy". The docs and the
  setup helpers name the VS Code extension by its ID, `rehearsal-db.rehearsal-db`.

### Fixed

- After a passing `run`, `candidates` no longer says there are no candidate migrations
  while `status` lists them. Both name the files already applied to the current
  sandbox, and `candidates` counts them next to `Pending`.
- A failed migration's terminal output states the cause once and gives the database's
  error code without the encoded migration input, the raw context or process byte
  counts. The statement that no SQL change or retry was made is a `Note:` rather than a
  suggestion. `--json`, `--debug`, the saved result and the diagnostic ID are unchanged.
- After a failed `run`, `status` says which file to fix before running again, or that
  the file has changed and `run` rehearses the change.
- When other Rehearsal work blocks `engine stop`, the readable output names each
  command in progress with its process ID. The JSON is unchanged.
- The guide's baseline draft preview no longer tells you to rerun with `--write` above
  its own prompt to write the files.

## [2.16.0] - 2026-12-22

### Added

- Supabase projects can declare made-up test accounts in the runtime policy with
  `testAccounts`. Every restore and reset creates them in local Auth with a confirmed
  `<name>@rehearsal.test` email, declared claims and a generated password, so a tester
  or a proof can sign in as an administrator, a member or any other role without a
  provider or copied data. `identity accounts` lists them.
- `identity draft` drafts the identity policy from the local sandbox: the chosen
  copied account, every `public` foreign key that points at the Auth user table and a
  matcher whose hash is computed from an environment variable, so the email or provider
  account ID is never written or printed. It writes only with `--write`.
- `identity sign-in` lets you sign in locally as a copied account without a provider,
  an identity policy or a transfer. After a preview and a confirmation that names the
  account, Rehearsal gives the account's placeholder Auth user a generated password in
  the sandbox and applies it again after every reset. `--remove` turns it off.

## [2.15.0] - 2026-12-20

### Added

- `doctor explain` asks Claude what the failed `doctor` checks mean for your database,
  migration tool and package manager and what to do next. Like `result explain`, it is
  optional, uses your own Anthropic API key, prints the exact text first and sends it
  only with `--confirm-explain=<digest>`. It sends Rehearsal's own findings and the
  detected tools and versions, with environments renamed and recognised paths and
  secrets masked; no project file, configuration or data.

### Changed

- `result explain` now also explains a result that failed without naming a migration
  file, such as a refusal, a failed proof or an application that did not start. It
  sends only the saved summary with recognised paths masked; no SQL, proof command or
  proof output. Before, it reported that there was nothing to explain.

## [2.14.0] - 2026-12-20

### Added

- `result explain` asks Claude why the migration in the latest saved result failed. It
  is optional and uses your own Anthropic API key (`ANTHROPIC_API_KEY`). The command
  first prints the exact text it would send and sends nothing; repeating it with
  `--confirm-explain=<digest>` sends that text once and prints the answer. The text is
  the saved failure summary, the failed migration file's SQL and the database's first
  error line with the token at the error position. Table rows, baseline data and
  credentials are never sent, and nothing is applied.
- `candidates review` asks Claude to read the pending migrations for production risks a
  rehearsal cannot show: blocking locks, table rewrites, dropped data, constraints
  existing rows may violate and missing backfills. Like `result explain`, it is
  optional, uses your own Anthropic API key, prints the exact text first and sends it
  only with `--confirm-review=<digest>`. It sends the pending migrations' filenames
  and SQL and nothing else, and it never blocks or changes a run.
- A failed Supabase or PostgreSQL migration saves the database's first error line in an
  owner-only file, `.rehearsal/results/<result>-database-error.json`, with secrets
  masked and the 20 newest kept, so `result explain` can show it. The line is still
  printed only with `--debug` and is not part of the result summary or any `--json`
  output. It can contain names or values from your schema or data.

## [2.13.1] - 2026-12-19

### Fixed

- SQLite migrations can run `ALTER TABLE … ADD COLUMN` on a `STRICT` table, and add a
  column with a `CHECK` constraint to any table. SQLite checks the table's existing
  rows for these statements, and Rehearsal refused that check with "Rehearsal does not
  run this kind of statement". `run`, `migrate` and `baseline draft` were affected, so a
  project whose tables are all `STRICT` could not rehearse most column additions.
  Migration SQL still may not contain PRAGMAs of its own.

## [2.13.0] - 2026-12-19

### Added

- Prisma 7, Prisma 8, Drizzle and Knex now run from pnpm's default linked installs, Bun's
  linked workspace installs and Yarn's `nodeLinker: pnpm`, not only from real folders.
  Rehearsal follows a link only when it sits in a `node_modules` folder in the project
  and reaches, in one relative step, a real folder inside the project's
  `node_modules/.pnpm`, `.bun` or `.store` folder. It verifies the real folders, which
  are what Node loads. Each link is fingerprinted and checked again during the run like
  the package files. Installs without links keep the fingerprint they had before.
- Yarn Plug'n'Play, and links Rehearsal does not follow, such as pnpm's global virtual
  store, are refused with an explanation and the setting to change instead of a
  general toolchain error. Setup detection and `discover` apply the same rules.
- When a migration tool's packages require one that isn't installed, such as the peer
  dependencies Yarn leaves out for Prisma 7 and Prisma 8, Rehearsal now names the
  missing packages and the project's own add command instead of a general toolchain
  error. Setup and `discover` report the same problem. The refusal itself is unchanged:
  every package a tool can load must still be installed in the project.
- `doctor` checks the configured Prisma 7, Prisma 8, Drizzle or Knex install with the
  same read-only checks as a run, so it isn't READY for an install a run would refuse.
  The new **Migration tool install** check names the problem and its fix.
- Setup, `discover` and `doctor` recognise Bun projects from `bun.lock` or `bun.lockb`
  instead of reporting them as npm. Setup writes `bun run` commands for them, and
  `doctor` checks that the `bun` command is on `PATH`.

## [2.12.0] - 2026-12-15

### Added

- `setup` and `init`, and so **Set the stage** in the guide, recognise Prisma 7, Prisma 8,
  Drizzle and Knex in a PostgreSQL project. When exactly one tool is found and its
  packages are installed at the supported versions, the drafted config includes the
  matching `postgresql.migrationTool` settings and migration folder. Otherwise the
  settings are left commented out with a CHECK note naming the packages that are
  missing, linked or at another version, or the tools that compete. The setup summary
  shows a `Migration tool` line, and a detected tool counts as PostgreSQL evidence
  when a stray SQLite file is also present. Detection reads file names, `package.json`,
  Prisma's schema and lock file, `drizzle.config.*` as text, and installed packages'
  own `package.json`; it never runs project code or reads `.env` files.
- `discover` lists the installed versions of each detected tool's packages and, when
  one tool is ready, suggests its `postgresql.migrationTool` settings instead of
  asking for a decision, so the Starter's Project setup page shows them too.

### Changed

- The packaged guides are rewritten for developers new to Rehearsal: a first-hour path
  through getting started, a capabilities page that starts from the migration tool and
  database you use, and walkthroughs for PostgreSQL, Supabase, Prisma 7, Prisma 8,
  Drizzle and Knex.

## [2.11.0] - 2026-12-13

### Added

- `baseline draft` also drafts Knex and Prisma 8 projects. Only their own tool can
  apply these migrations, so the draft runs Knex or the Prisma 8 SDK in the isolated
  runner a rehearsal uses, after the project's runtime prerequisites, against the
  throwaway container published on a random port bound to `127.0.0.1`. It writes the
  ledger the tool recorded there and, for a new privacy policy, the native cutoff;
  the tool's own tables never become records. For Knex, `--through` takes a migration
  file name, with or without `.cjs`, and later files stay candidates. A Prisma 8
  baseline holds the whole compiled graph, so its `--through` must name the newest
  migration folder. `setup`, `doctor` and the guide offer the draft to these projects
  too. When the Docker engine cannot see the project folder, a Knex draft fails with
  `BASELINE_DRAFT_ENGINE_FOLDER_UNSHARED` and names the folder to share, as `run` does.
- `baseline draft` also drafts PostgreSQL projects that use Prisma Migrate 7 or
  Drizzle. It applies their migration SQL in the same throwaway container, without
  running Prisma or drizzle-kit, and writes the ledger rows the tool itself keeps:
  `migration_name`, `checksum`, `finished_at` and `rolled_back_at` for Prisma, and
  `id`, `hash` and `created_at` for Drizzle. A new privacy policy gets the native
  cutoff. `--through` takes a Prisma migration folder or its version, or a Drizzle
  journal entry's tag or SQL file name; later migrations stay pending. `setup` and the
  guide offer the draft to these projects too.
- A failed migration names the file, where the database tool says it failed and the
  file's place in the run, such as "failed at statement 1 (migration 14 of 14 for
  primary)". Supabase reports the statement and psql the line; Supabase failures used
  to name no file. The first suggestion names the file to fix, JSON adds
  `error.context.failedMigration`, and the saved result's `failure.migration` adds
  `target`, `position`, `statement` and `line`, which `result` shows as a
  `Failed migration:` line. `--debug` adds the tool's first error line and the token
  at its error position; SQL and provider output otherwise stay withheld.
- `cleanup` lists earlier runtimes: Supabase and PostgreSQL runtimes this project
  started under a runtime ID its configuration no longer names, for example after
  `runtime.projectId` changed. Each shows its volume count, size, creation date and
  the configuration file that started it, and `cleanup --write` removes them with the
  rest of the confirmed preview. Rehearsal now records each runtime when it starts,
  in `runtimes-v1` under the user state directory; a runtime last started by an
  earlier version has no record and is not listed.

### Changed

- Commands that change a project start faster from a slow drive. The check that the
  installed package does not change during the command now reads up to 16 of its files
  at once instead of one at a time. On a USB drive whose file cache had been evicted,
  a full pass was 1.1 to 2.7 times faster; warm passes still take about 20 ms. The
  check still hashes the exact bytes of every packaged file.
- `cleanup.retainBaselineGenerations` defaults to 1, so cleanup keeps only the active
  baseline generation. Set 2 or more to keep earlier generations as rollback copies.
  Configurations written by earlier `setup` versions set 2 and keep it until changed.
  In a SQLite project whose configuration leaves it unset, a sandbox built before
  upgrading is reported out of date once (`SQLITE_SANDBOX_STALE`); `run` or `reset`
  rebuilds it.
- The npm package no longer ships the maintainer pages `docs/architecture.md`,
  `docs/releasing.md` and `BENCHMARKS.md`, and the documentation site no longer lists
  them. They stay in the repository.
- The setup helpers in `installers/` install Core 2.10.0 instead of 2.5.0.
- After `reset`, the next step names `rehearsal run` and the number of candidate
  migrations waiting, keeping `open` and `verify` as alternatives. With none waiting
  the hint is unchanged. `reset --json` returns the same sentence in
  `data.nextAction`.

### Fixed

- The confirmation before `run` counts and lists files already applied to the current
  sandbox, which `run` applies again after restoring the baseline, and says how many
  of them are. It used to show, for example, "1 candidate migration" when `run` was
  about to apply two. The candidate digest is unchanged.
- SQLite `open` before the first `run` or `reset` gives the same `SQLITE_SANDBOX_MISSING`
  refusal as `start` (exit code 9), naming the command that creates the sandbox. It used
  to report a general runtime dependency failure that suggested `doctor`. An
  out-of-date or unfinished sandbox gets the `SQLITE_SANDBOX_STALE` or
  `SQLITE_RUNTIME_DIRTY` refusal `start` gives.
- When the Docker engine cannot see a Knex project's folder, for example a project on
  an external drive that Colima does not share, the failure says so and names the
  folder to share, with the Colima and Docker Desktop settings that share it. It used
  to stop with an unclassified worker failure and keep a recovery record for a worker
  that was never created. Rehearsal now drops that record only after confirming that
  no container answers to the worker's name or token; otherwise it keeps it. The
  native failure's new reason is `engine-folder-unshared`.
- A failed Drizzle Kit, Prisma Migrate or Prisma 8 migration made `run` report an
  unsafe environment (exit 3), because its withheld-output note mentions credentials.
  It is now a candidate migration failure (exit 6), or an invalid baseline (exit 4)
  when the baseline's own migrations fail to replay. The message names the phase and
  the tool: "The confirmed candidate native migration failed (Drizzle Kit migrate,
  exit 1)." SQL, credentials and provider output stay withheld.
- Checks that read project files, such as native toolchains, migration folders,
  baselines, receipts and Insights input, no longer refuse at random when another app
  changes a folder above the project, for example by saving a settings file in the home
  folder. The Knex toolchain check reported this as a wrong Knex install. Folders above
  the project must still be the same folders on the same path, and every change check
  inside the project is unchanged.
- Knex migrations run on a Docker engine that uses the containerd image store, which
  newer Docker installs use by default. That store reports the worker image by its
  pinned index rather than its platform's config digest, so every Knex run refused with
  "The reviewed local Knex worker image or engine is unavailable or changed". Rehearsal
  accepts either ID; the architecture, OS and Node version checks are unchanged.
- The documentation now says that interactive commands check npm for a newer release
  and how to turn that off, names the qualified PostgreSQL and Supabase CLI versions,
  points newcomers to `try` before the tutorial, marks Pro as paused, and uses the
  current name of VS Code's WSL connection. The glossary covers the terms the guides
  use.
- `inspect insights` reads a target whose `migrationDirectory` passes through a
  Rehearsal baseline's `.rehearsal/current` link, such as a dependent target that uses
  the migrations stored in another baseline. It used to refuse every run in such a
  project. It follows the link only to a real generation folder beside it whose
  manifest names that generation, and still refuses other symbolic links. Each
  refusal now names the file or folder, its target and the check that failed, such as
  `path_alias` or `not_utf8` in `error.context.rule`, and `--debug` adds the specific
  check. It used to give one message for every check.
- Baseline generation folders can be deleted with `rm -r` or a file manager. Rehearsal
  made them read-only, so deleting one needed a permission change first. Their files
  stay read-only and are still checked against the manifest before use.
- Removing a container also removes its anonymous volumes, which Docker creates when an
  image declares a volume Rehearsal does not mount by name. PostgreSQL `stop` and
  runtime removal, Supabase runtime removal, the Knex worker and `cleanup containers`
  used to leave them behind. Named volumes, which hold database data, are kept as before.
- When container retirement fails and a volume cannot then be inspected, its
  preservation is reported as unknown. It used to be reported as preserved.
- The GitHub Action can rehearse a pull request that adds a Drizzle or Knex migration.
  `baseline create` used to refuse a Drizzle or Knex ledger that left migrations
  pending, so the step failed at the baseline. Now, as for plain SQL and Prisma
  Migrate 7, the baseline holds the migrations the ledger records as applied and the
  rest are candidates. A Drizzle baseline then stores the journal cut to the applied
  entries; the project's files are not changed. Prisma 8 still needs every migration
  applied and now says why, instead of calling the ledger malformed.
- A failed migration no longer ends with "Refused: The runtime was not reported as
  trusted.", which read like a second failure, or suggests `rehearsal doctor`, which
  cannot find the failing file.
- SQL migrations whose names use hyphens or capital letters, such as
  `20260101000000_create-profiles.sql` from `supabase migration new`, work in
  PostgreSQL, Supabase and SQLite baselines. PostgreSQL and Supabase baseline creation
  used to refuse them as an invalid bundle entry, and SQLite refused the whole folder.
  A name a baseline still cannot hold, such as one with a dot or a space, is refused
  by name with the rule, and the active baseline is unchanged.
- SQLite skips files in the migration folder that do not end in `.sql`, such as a
  Finder `.DS_Store`, as PostgreSQL and Supabase already did. One such file used to
  refuse the whole folder.
- A misnamed `.sql` file in the migration folder is refused with the folder as a
  readable path, the expected `YYYYMMDDHHMMSS_name.sql` and how to fix it, with exit
  code 7. PostgreSQL and Supabase showed the folder as a percent-encoded `file://`
  URL with no hint; SQLite reported a 1,000-file limit and exited 3.
- SQLite `doctor` checks that the configured start and proof commands name existing
  package scripts, as PostgreSQL's `doctor` does. It used to report READY when, for
  example, `npm run dev` had no `dev` script, and `run` then failed at application
  start.
- SQLite `doctor` says why its baseline check fails, such as no baseline yet or a
  misnamed migration, which it now finds before the first baseline exists. It used to
  report only "No valid matching SQLite baseline is available."
- `baseline prepare` and `baseline create` refuse an input path that does not exist
  as `BASELINE_INPUT_INVALID` (exit code 2), naming the path and pointing records and
  ledger to `baseline draft`. For PostgreSQL and Supabase this also covers an empty
  path, a path outside the project and a missing Storage asset file. PostgreSQL and
  Supabase reported a missing records file as an internal failure (exit code 10) and
  a missing ledger as a migration failure (exit code 7), without the path; SQLite
  printed a raw `ENOENT` from `lstat` (exit code 9).
- When the `docker` command is not on `PATH`, container commands such as `start`,
  `stop` and `stop-stale` also say what still works: the commands
  `inspect capabilities` lists as offline, such as `run --dry-run`, `candidates` and
  `inspect migrations`.
- `engine status` and the `engine stop` preview say when the `docker` or `colima`
  command is not on `PATH`, and status adds how to install an engine. They used to
  report the engine as unknown and the Colima profile as one that "could not be
  observed safely". The JSON is unchanged.
- The `cleanup` preview no longer reports "No runtime found" when Docker is
  unavailable. It says the project's containers and volumes could not be inspected.
- SQLite `doctor` and `try` check the `lsof` that the SQLite sandbox runs:
  `/usr/sbin/lsof` on macOS and `/usr/bin/lsof` on Linux. They used to look `lsof`
  up on `PATH`, so on macOS without `/usr/sbin` on `PATH`, `try` refused with an
  Ubuntu install hint. On Linux, an `lsof` elsewhere on `PATH` could pass the check
  and leave reset and discard to fail. The hint now fits the platform.
- In a project with dependent targets, `candidates`, `explain` and
  `inspect migrations` label the digest `run --confirm-candidates` takes as the
  combined digest. `inspect migrations` used to print only the primary target's
  digest, under the same "Candidate digest" label; it now labels that one as the
  primary target's and also prints the combined digest, which its JSON adds as
  `combinedCandidateSha256`. When another target cannot be inspected, that field is
  `null` and the primary target's report is still shown.
- Before a project's first baseline, `doctor` on PostgreSQL and Supabase says once
  that no baseline exists yet, and its suggestion names the command that creates one:
  the project's `baseline draft --through=<newest migration>`, or `baseline create`
  for projects a draft does not support. The baseline permission and migration
  history checks are left out until a baseline exists, instead of repeating the same
  failure with suggestions that did not apply.
- A missing sanitization policy is reported once by `doctor`, in the sanitization
  policy check: "No sanitization policy has been created yet", with the step that
  creates one, `baseline draft --through=<newest migration>` or `baseline prepare` for
  projects a draft does not support. The project paths check no longer fails a second
  time for the same file. Check IDs and statuses are unchanged.
- A Knex or Prisma 8 `baseline draft` leaves no empty `.rehearsal/runtime` folder in a
  project that had none. The draft runs the tool from a private folder inside the
  runtime folder and now also removes the runtime folders it created, while they are
  empty. A runtime folder the project already had stays as it was.
- A failed Knex migration made `run` report an internal failure (exit 10). As for a
  failed Drizzle Kit or Prisma migration, it is now a candidate migration failure
  (exit 6), or an invalid baseline (exit 4) when the baseline's own migrations fail to
  replay, and the message names the phase: "The confirmed candidate native migration
  failed (Knex migrate, exit 1)." A Knex worker failure whose cleanup Rehearsal could
  not confirm keeps its own message and its recovery evidence.

### Documentation

- The command reference and the CI guide say why a failed Prisma Migrate, Prisma 8,
  Drizzle Kit or Knex migration names no file: Rehearsal withholds the tool's output,
  and Drizzle Kit and Knex roll back every pending migration in one transaction.
- Rehearsal never pulls images, so the CI guide's PostgreSQL example pulls
  `postgres:17-alpine` before the action, and a Knex project also pulls the reviewed
  worker image its isolated runner needs.

### Maintenance

- The release gate's resources scenario requires BuildKit and says so before it packs
  or builds anything, rather than falling back to the legacy builder, which left an
  untagged intermediate image behind. Its cleanup also removes any image that still
  carries the run's own label.

## [2.10.0] - 2026-12-11

### Added

- When Supabase fails to start with under 2 GiB of engine memory free, the failure
  report adds a `Low engine memory` hint with the free and total memory and the number
  of running containers. PostgreSQL and SQLite failures are unchanged.
- Supabase startup failures name the services whose logs the Supabase CLI dumped after
  its health wait (`not_healthy`) and report one-shot container exits as
  `container_exit_N`, or `container_killed` for exit 137. Logs are still never kept.
- `baseline draft --through=<migration>` gets a SQLite project to its first baseline
  without hand-written files. It never opens your database: it builds a new one from
  the migrations through the one you name, adds three synthetic rows per table and
  previews the migration ledger, the rows and the privacy policy. `--write` creates
  `rehearsal/sqlite-ledger.json`, `rehearsal/synthetic.sqlite` and, only when none
  exists, a privacy policy with every column `KEEP`. It never overwrites a file.
- `baseline create` accepts the drafted `rehearsal/synthetic.sqlite` as well as
  `sqlite.sourceDatabase` for SQLite projects.
- `baseline draft` also drafts PostgreSQL projects with plain SQL migrations. It builds
  the database in a throwaway container from `postgresql.image`, with no published
  port, removes it afterwards and never connects to your database. `--write` creates
  `rehearsal/migration-ledger.json`, `rehearsal/synthetic-data.ndjson` and, only when
  none exists, a privacy policy with every column `KEEP`, so `baseline create` works
  straight away. Tables whose names are not lowercase are left out and listed.
- `baseline draft` also drafts Supabase projects. A throwaway local stack under its own
  project ID applies the migrations through `--through` with the Supabase CLI, so the
  drafted ledger holds exactly the statements the CLI recorded. Synthetic rows go only
  into your own schemas; columns that reference `auth.users(id)` point at synthetic Auth
  users that the restore creates. The stack is always stopped and removed. `setup` and
  the guide offer it to Supabase projects too.
- The guide offers **Draft a first baseline** for SQLite projects and PostgreSQL
  projects with plain SQL migrations. It asks which migration the baseline already
  includes, shows the draft and writes it only when you approve; SQLite projects then
  get **Create the baseline** for the drafted files.
- Knex 3.3.0 migrations on PostgreSQL with pg 8.23.1, opt-in through
  `postgresql.migrationTool: { kind: "knex", ... }`. Rehearsal runs the real
  `knex.migrate.latest()` in a throwaway Linux container with no network, read-only
  files and its own restricted database role; migration JavaScript never runs on your
  machine. Restore and verification each sign in as a separate restricted role.
  Baselines use format 5, keyed by migration filename. Knex keeps no checksums of
  applied files, so a baseline locks the migration code you reviewed and says so; it
  cannot prove which bytes originally ran. Needs Docker on macOS, Linux or WSL; native
  Windows is refused before anything changes.

### Changed

- `setup`, the guide and `baseline prepare` point SQLite projects to `baseline draft`
  for their first baseline. `setup` prints the exact command, with your newest
  migration filled in, for SQLite and plain-SQL PostgreSQL projects that still need
  baseline inputs.
- The SQLite baseline activation message counts rows and tables correctly ("1 table").

### Fixed

- `inspect insights` and `inspect impact` refuse a migration tool they cannot
  analyze, such as Knex JavaScript or Prisma 8 compiled operations, with a
  configuration error instead of an internal failure. Nothing is executed and no
  database is contacted.

## [2.9.0] - 2026-12-10

### Changed

- Installing Rehearsal no longer runs an install script. npm 12, pnpm 10 and Bun block
  install scripts by default, and npm 12 warned that it had blocked Rehearsal's.
  `npx @rehearsal-db/core setup` previews the first-run files and `setup --write`
  creates them, the same with every package manager. `doctor` now points to `setup`
  when no configuration exists. Existing configurations are unaffected.
- `setup` without `--target` picks the database the same way the install step, `init`
  and the guide did: Supabase when the project has a Supabase config, SQLite when it
  finds SQLite, otherwise PostgreSQL. It previously chose Supabase for every project
  that was not SQLite.

## [2.8.1] - 2026-12-09

### Fixed

- `doctor` accepts pnpm and Yarn projects. Setup already wrote `pnpm` or `yarn` commands
  for them, but doctor's package-manager check failed them as "not yet supported".
  It now passes when the detected tool is on `PATH`, and otherwise names the lockfile
  and the missing command, for example "yarn is detected (yarn.lock), but the yarn
  command was not found on PATH."

## [2.8.0] - 2026-12-09

### Added

- A GitHub Action (`github-action/`) rehearses a pull request's pending migrations on
  a GitHub-hosted runner. It builds the baseline from committed synthetic or sanitized
  records, checks readiness, confirms exactly the listed candidate digest, runs the
  rehearsal and writes the one-line result to the job summary. It needs Core 2.7.0 or
  later, `contents: read` and no secrets. See [Rehearse in CI](docs/ci.md).
- `rehearsal setup --target=sqlite` drafts a SQLite `rehearsal.config.mjs`. Without
  `--target`, `setup`, `init`, the guide and the install step now recognize a SQLite
  project and stop proposing Supabase or PostgreSQL for it. Detection reads file
  headers in common data folders, `prisma/schema.prisma` and `drizzle.config.*` as
  text; it never runs project code. The draft names the detected source file and SQL
  migration folder with CHECK comments, and points out Prisma or Drizzle migration
  folders that SQLite rehearsals don't read. Privacy decisions and the migration
  ledger are still written by hand.
- `init` reports Prisma, Drizzle and plain SQL migration folders under "Detected
  migrations" (`detected.migrationHistory` in JSON), not only `supabase/migrations`.
  The guide counts Prisma and Drizzle migrations as migration history for PostgreSQL.
- `application.proofOutput: "print-tail"` prints the last 12 masked lines of a failed
  proof's stderr and stdout in the terminal, for projects whose proof output is safe to
  show. The default, `"private"`, keeps the output only in the saved file, and the
  failure now suggests the setting.

### Changed

- A mistyped command or option now names the closest supported one, or the subcommands
  a word such as `inspect` or `baseline` needs, instead of printing the whole help. This
  includes `--json` output. `--config path` and other value options written with a
  space get a hint to use `--config=path`, and short options such as `-v` are refused
  with the matching long options instead of being read as a command. The default
  `--help` leaves out the paused managed-protocol prototype commands; `--help --verbose`
  lists them.
- SQLite failures now say what to fix. A privacy policy decision that breaks a
  constraint in the copied baseline is refused as `SQLITE_POLICY_CONSTRAINT` (exit
  code 2, previously `internal_failure`), naming the table, columns and constraint,
  never values, and the refused attempt removes its files. A failed migration is
  reported as `SQLITE_MIGRATION_FAILED` (exit code 6, previously 7) with the file,
  statement number, line, SQLite result code and a fixed reason; migrations now run
  one statement at a time, as SQLite does, to know the position. Before the first
  baseline, `candidates`, `explain`, `run`, `status`, `verify`, `reset` and `discard`
  return `SQLITE_BASELINE_MISSING` (exit code 4, previously 9 or 7) with `doctor`'s
  guidance instead of an internal file error or withheld details.
  A dirty sandbox now says how to recover it. Other failed baseline attempts name the
  folder they keep, and `doctor` lists unfinished attempts. The new exit codes match
  the documented meanings; the earlier ones were misclassifications.
- A failed application proof, dependent proof or preparation command no longer hides
  its output. Rehearsal saves the end of its stdout and stderr in an owner-only file in
  `.rehearsal/results/`, with connection strings, JWTs, bearer tokens and Supabase keys
  masked, and names the file in the failure, in `error.context.proof.outputFile` and in
  `rehearsal result`. The 20 newest files are kept. The failure now suggests
  `rehearsal open` to inspect the migrated sandbox, unless the run discarded it, instead
  of running the command directly against the source database.
- When another Rehearsal operation holds the project lock, the refusal names its command
  and start time and uses the new `operation_in_progress` category with exit code `11`,
  instead of `internal_failure` (exit `10`).

### Fixed

- SQLite `start`, `stop`, `verify`, `migrate` and `discard` before the first `run` or
  `reset` now say that no sandbox exists yet and how to create one
  (`SQLITE_SANDBOX_MISSING`, exit code 9), and `status` reports it as stopped. After an
  edit to the configuration, a new baseline or a changed applied migration, `status`,
  `start`, `stop`, `verify` and `migrate` say the sandbox is out of date and that `run`
  or `reset` rebuilds it (`SQLITE_SANDBOX_STALE`, exit code 7). Both used to report "The
  SQLite operation refused or failed; private details were withheld", and the second
  was classified as an unsafe environment.
- `Ctrl+C` or `Ctrl+Z` during a guided `run`, `reset` or `refresh` now cancels the
  action the same way as the typed command: Rehearsal stops the processes it launched,
  such as a running application proof, saves a cancelled result and exits with code
  `130`. Before, `Ctrl+C` ended the guide without cleanup and `Ctrl+Z` exited with code
  `0`, and in both cases the proof kept running.
- The guide holds the project lock only while an action runs, not for the whole session,
  so `rehearsal run` from another terminal or the VS Code extension works while the
  guide waits at its menu. `Ctrl+Z` exits the guide only from its menus.
- `Ctrl+C` at a `--plain` guided prompt cancels that prompt, as it does with styled
  prompts, instead of failing with `Aborted with Ctrl+C` as an internal failure.
- In a styled terminal, `Ctrl+C` while a progress spinner was showing exited with code
  `0`, typed or guided, leaving launched processes running, no saved result and a stale
  project lock. The spinner no longer reads the keyboard, so cancellable commands such
  as `run` now cancel with code `130` there as well.
- When the application does not become ready, `run` and `open` report it as an
  application failure (`APPLICATION_READINESS_TIMEOUT` or
  `APPLICATION_EXITED_BEFORE_READY`, exit code 8) instead of `internal_failure`. The
  report gives the readiness URL, expected status, last response or connection error,
  elapsed time and configured timeout, also in `error.context.readiness`. The start
  command's masked output is saved privately as `.rehearsal/results/<time>-app-<id>.log`,
  and the final line says "Application did not become ready".
- When `run` fails after its sandbox is ready, it now lists its progress: each target's
  restore and applied migrations, the stages that passed, the one that failed and those
  that did not run. A `Sandbox:` line then says whether the sandbox is still available,
  stopped with its data or discarded under `lifecycle.run`, with the command to use
  next. Terminal output only; `--json` output is unchanged.
- `doctor` no longer reports a slow Supabase CLI as unavailable. The version probe
  now allows 10 seconds instead of 2, which covers a cold start of the npm `supabase`
  package. A failure says whether the CLI was not found, did not answer in time or
  exited with an error, with the time taken and guidance for that case. A pass names
  the version and the executable that answered (`--verbose` or `--json`), so a
  different CLI found through `npm run` or `npx` is visible. The PostgreSQL image check reports
  `docker image inspect` the same way.
- A running Docker engine is no longer reported as unavailable when its first
  `docker info` takes more than 2 seconds, as it can on a fresh GitHub-hosted runner
  (3.5 to 4.2 seconds observed). `doctor` failed with "Docker-compatible runtime is
  unavailable" about one time in three there. Docker context and engine probes now
  wait up to 10 seconds.
- Installing or updating the package in a project that already has a SQLite
  configuration no longer warns that Rehearsal "could not safely create project files".
  The install step now leaves that project as it is and reports it ready; SQLite needs
  no generated runtime files.
- A `rehearsal.config.mjs` that prints to stdout, for example through
  `import "dotenv/config"` with dotenv 17, no longer breaks `--json` output. Rehearsal
  moves what the config prints while loading to stderr and warns once. With `--json`, the
  JSON result is now the only output on stdout; progress lines and other stray output go
  to stderr.
- First-run refusals now name the cause and the next step instead of a raw file error
  or an internal failure:
  - `cleanup`, `resources`, `environments` and `stop-stale` on a SQLite project stop
    with `CONTAINER_TARGET_REQUIRED` (exit 2) and the SQLite commands to use, instead
    of `internal_failure` (exit 10).
  - `setup` and `init` in a folder without a valid `package.json` stop with
    `PACKAGE_JSON_NOT_FOUND` or `PACKAGE_JSON_INVALID` (exit 2).
  - A folder without a Rehearsal configuration stops with `CONFIGURATION_NOT_FOUND`
    and suggests `rehearsal setup`.
  - A missing candidate confirmation with no pending migration prints the exact
    empty-set `--confirm-candidates=` value instead of asking to review every file.
- Human failure output no longer repeats the message as `Actual:` or prints the generic
  `Expected:` line for unclassified failures. JSON output is unchanged.
- A malformed migration ledger row now names its row number, the field to fix and
  the expected row format, instead of "contains an invalid row". A row with
  `filename` and `sha256` is identified as a SQLite ledger. Statement text is never
  printed, and the exit code is unchanged.
- `baseline prepare` on a SQLite project stops with
  `BASELINE_PREPARE_TARGET_UNSUPPORTED` (exit 2) and points to the hand-written SQLite
  policy and ledger, instead of failing on the ledger format.
- A missing `docker` command and an installed engine that is not running now get
  separate messages, each with its fix. `doctor` names the case in its
  Docker-compatible runtime check, its `Engine:` line and
  `containerEngines.unavailableReason` (`cli_missing` or `engine_not_running`), and the
  PostgreSQL image check points to it instead of asking to pull the image. Runtime
  commands stop with `DOCKER_CLI_MISSING` instead of "Docker engine selection is
  unsupported or ambiguous". PostgreSQL startup now reports `engine_unavailable`
  evidence, as Supabase already did, instead of `unknown`, and both suggest starting
  the engine instead of looking for a resource shortage.
- SQLite `run`, `start`, `verify`, `reset` and `stop` no longer repeat "File
  availability is not a database daemon or a count of application connections." after
  their status lines. `status` still prints it.
- `discover` without `--json` lists what it detected, suggested and needs you to
  decide, with each value, confidence and question, and ends with the next command,
  instead of printing only three counts. `--json` is unchanged.
- On a new project, `rehearsal doctor` names a missing file relative to the project,
  such as `infrastructure/rehearsal/sanitization-policy.json does not exist.`, instead
  of a raw `ENOENT` error with an absolute path. A missing baseline reads `No baseline
has been created yet (.rehearsal/current does not exist).` `candidates`, `start`,
  `status` and other commands that need a baseline now say no baseline has been created
  yet and how to create one, instead of `ENOENT: no such file or directory, readlink`.

## [2.7.0] - 2026-12-07

### Added

- Keep Rehearsal's data copies out of Git. Whenever Rehearsal writes to a `.rehearsal`
  directory, for any target, it adds a `.rehearsal/.gitignore` containing `*` if one is
  missing. An existing `.rehearsal/.gitignore` is never changed, and a symbolic link
  there is refused. `rehearsal doctor` now warns when Git tracks files in a `.rehearsal`
  directory or does not ignore it; the warnings do not change readiness.
- `run`, `verify` and `reset` end with a one-line result and save an owner-only summary
  in `.rehearsal/results/`, keeping the 20 newest. `rehearsal result` shows the latest
  one, with `--json` for scripts, CI and editors. A failed project proof also reports
  `error.context.proof` with its command and exit code.
- `rehearsal try` shows a complete first rehearsal on bundled synthetic data. It checks
  the host and Node.js first, copies a small SQLite sample into a new private temporary
  folder, runs `baseline create`, `candidates` and `run` there with short explanations,
  and ends with the run's one-line result and next steps. A passing `try` removes the
  folder; `--keep`, a failure or `Ctrl+C` keeps it. It never reads or writes the current
  directory. The sample ships in the package under `samples/`.

### Changed

- SQLite rehearsals now also run on SQLite 3.54.1, which Node.js 24.22.3 and
  later 24 releases, Node.js 26.13.1 and VS Code 1.149 bundle. Before, a routine
  Node.js or VS Code update switched SQLite off. When SQLite is refused,
  `rehearsal doctor` now names the Node.js and SQLite versions it found and Node.js
  releases to use instead. New SQLite baselines record the SQLite version that
  created them; existing baselines stay valid.
- `REHEARSAL_USER_STATE_DIRECTORY` now also holds project-operation locks and
  operation activity history, and is passed to Rehearsal's child processes. Without
  it, these files stay in the OS temporary directory as before.
- Docs, CLI hints, setup output and newly generated config comments now use
  `npx @rehearsal-db/core …` instead of `npx rehearsal …`. Without a local install, a
  bare `npx rehearsal` can fetch and run an unrelated npm package named `rehearsal`.
  The `rehearsal` command, its subcommands and `npm run` scripts are unchanged.
- Locked dependencies are updated within their existing ranges: `@clack/prompts`
  1.9.0, which new installs already resolve, plus Vitest 5.1.2, Prettier 3.10.2,
  marked 18.4.0 and `@lydell/node-pty` 1.2.0-beta.18 for development and tests.

### Fixed

- SQLite migrations that rename a table, including the usual rebuild-then-rename
  pattern, no longer fail with a migration verification error. Rehearsal allows only
  the temporary-catalog reads and updates SQLite makes internally during a rename;
  temporary objects, attached databases, PRAGMAs and schema-catalog writes stay
  refused.
- SQLite migrations can now drop a column with `ALTER TABLE … DROP COLUMN`.
  Rehearsal had read the dropped column's name as a database name and refused the
  statement.
- On Node.js 26, SQLite baselines no longer fail when a table holds a rowid larger
  than 2^53.

### Security

- Every GitHub Actions workflow, including npm publication, runs actions pinned to full
  commit SHAs, so a moved action tag cannot run with publishing authority. Dependabot
  keeps the pins current. CI jobs are time-bounded and superseded pull-request runs are
  cancelled; required checks are unchanged.

## [2.6.0] - 2026-12-04

### Added

- Add `rehearsal inspect capabilities` for selected PostgreSQL/Supabase command
  requirements and optional recorded receipt inspection, without executing project
  configuration, probing engines, checking for updates or writing files.
  Recorded receipts do not establish current inputs or live database state;
  existing baseline formats, runtime requirements and SQLite capabilities are unchanged.

## [2.5.0] - 2026-12-03

### Added

- Show newer-version notices, release links and reviewed update commands during
  ordinary interactive CLI commands. Respect opt-outs and skipped versions; JSON,
  CI, pipes, help/version and shutdown remain quiet. Guide users see the update
  command before choosing whether to defer it.

## [2.4.1] - 2026-12-03

### Documentation

- Shorten installation and everyday guides, consolidate compatibility references,
  and remove internal planning and development records from public documentation.
- Clarify support links, update-consent migration, Supabase fixture prerequisites
  and the separate Prisma 7 / Prisma 8 RC support profiles.
- Add public-document privacy regression coverage to the existing documentation checks.
  Runtime behavior and dependencies are unchanged from 2.4.0.

## [2.4.0] - 2026-12-02

### Added

- Recognize conventional Prisma 8 contract and migration-graph metadata during
  read-only project discovery, without importing project configuration or executing
  migration TypeScript. Keep Prisma 8 histories out of flat-SQL setup suggestions.
  Prisma Migrate 7.10.1 remains supported.
- Add a separate, opt-in Prisma 8 compiled PostgreSQL app-graph execution path,
  hash identities and format-7 baselines, with pinned SDK validation, owned replay
  and exact baseline-prefix checks. See the
  [configuration contract](docs/configuration.md#native-prisma-8-migrations) for
  the supported profile and exclusions.
- Add a bounded, read-only Prisma 8 compiled migration integrity inspector through
  the advanced `@rehearsal-db/core/migrations` API. It checks the pinned upstream
  migration-hash format and returns redacted operation counts; it does not execute
  SQL, validate snapshots or establish migration safety.

### Maintenance

- Preserve explicit Electron Node mode for Prisma 8 inspection and migration
  workers when Core is launched from VS Code, while excluding ambient Node
  options and credentials.
- Accept both the legacy array and npm 12 name-keyed `npm pack --json` receipts in
  repository verification, retaining exact package identity, filename, checksum
  and package-content checks.

## [2.3.1] - 2026-11-28

### Documentation

- Correct default database shutdown and retained-data guidance in the README,
  getting-started, tutorial and configuration guides.
- Clarify compatibility and supported migration toolchains, and include the scoped
  SQLite workflow in the documentation entry point.
- Refresh the npm README with the reviewed installation, support and lifecycle guidance.

### Maintenance

- Align OS setup helpers with this release while preserving explicit installation
  consent, major-upgrade review and Windows/WSL boundaries.
- Match PostgreSQL fixture probes to their explicit local listener and retain bounded
  readiness failure diagnostics without changing product behavior or test deadlines.

## [2.3.0] - 2026-11-03

### Added

- An isolated native SQLite target: consistent source snapshots,
  fresh sanitized baselines, reviewed SQL migrations and owned-file lifecycle controls.
  Negotiated target capabilities, baseline format 6 and embedded-file status schema 2
  keep existing PostgreSQL/Supabase contracts separate. See [SQLite](docs/sqlite.md)
  for the qualified runtime, file/WAL limits, sampled-memory supervision and recovery boundary.

## [2.2.1] - 2026-11-03

### Fixed

- Preserve split UTF-8 output and exact raw-byte limits in owned processes.
- Keep empty quoted application arguments and reject an empty executable without
  promoting another token; application sessions and proof commands share one parser.
- Bound built-in PostgreSQL metadata, SQL and cleanup while keeping cancellation
  responsive. Existing custom adapters retain their synchronous SQL callback.
- Stream PostgreSQL and Supabase restores through bounded owned transport, preserving
  SQL deadlines and recovery when process or backend cleanup is unconfirmed.
- Refuse changed resource identities and retain recovery after failed Docker probes;
  keep explicitly configured engine auto-start available after baseline validation.

### Documentation

- Publish a complete released-capability catalog for Core and VS Code Starter,
  linked from both READMEs, with a separate roadmap for work not yet released.
- Make current READMEs, guides, roadmap statuses and release notes required
  deliverables of every release, including verification of the published pages.

## [2.2.0] - 2026-10-30

### Added

- Opt-in Drizzle Kit 0.31.11 / ORM 0.45.4 / pg 8.23.1 PostgreSQL migrations,
  with explicit native identities and byte-exact journal baseline format 4.
  Whole-journal baseline checks, native-prefix consent and bounded private execution
  preserve existing SQL/Prisma contracts. Initial SDK qualification targets
  PostgreSQL 17 on Ubuntu 24.04 x64 / Node 24; other combinations remain unqualified.

## [2.1.0] - 2026-10-30

### Added

- Opt-in pinned Prisma Migrate 7.10.1 history for PostgreSQL, preserving native
  migration paths, raw checksums and successful ledger entries in baseline format 3.
  Reviewed execution uses a private configuration and the installed local toolchain;
  native failures, cancellation and timeouts retain the data volume for explicit
  recovery. Existing SQL histories and baseline formats 1/2 keep their behavior.

### Fixed

- Advance owned SERIAL and identity sequences beyond restored integer IDs, preserving
  their configured direction, bounds and empty-table start. Explicit IDs before the
  generation range use the configured start; IDs beyond the advancing range refuse
  restoration. Non-sequence and generated columns
  are not treated as auto-incrementing values.

## [2.0.1] - 2026-10-28

### Fixed

- Keep the reviewed Docker context during repeated manager operations, including
  Supabase stop, even when the ambient default selects another context. Endpoint,
  TLS, explicit-selector and client-configuration checks remain in force.
- Automatic owned-Colima shutdown now confirms that the qualified profile is
  stopped and its captured VM has exited before retiring the startup receipt.
  An unavailable Docker daemon alone no longer counts as a stopped VM.
- Give graceful shutdown its own bounded command and pipe-close handling, while
  keeping metadata probes bounded separately. If Colima reports a command error
  but independent observations confirm the VM is off, show that warning explicitly.
  Unconfirmed outcomes preserve ownership receipts and data for recovery.

## [2.0.0] - 2026-10-25

### Added

- Configuration-independent `engine status` and exact-reviewed `engine stop`,
  separating selected-engine availability from VM state. The initial shutdown
  adapter requires a proven macOS Apple Silicon Colima 0.10.3 VZ default profile,
  shared-workload review and positive process-exit evidence; unsupported and
  uncertain outcomes remain explicit. No force or data deletion is requested.
- Machine-aware local engine options in discovery, setup and doctor, with explicit
  Docker selection preserved through runtime launch. Remote, TLS and ambiguous
  selectors refuse without switching engines or migrating existing data.

- Opt-in measured host/engine headroom admission inside the participating lifecycle
  queue. Unknown or insufficient capacity refuses a new phase without stopping
  existing workloads; this is cooperative admission, not a hard machine-wide limit.
- Optional private authenticated COPY encoding reuse with explicit retained-byte and
  free-disk budgets, exact immutable input binding and safe full-data fallback.
- Read-only `inspect sizing` reports baseline rows/bytes and existing reviewed shape
  evidence without resampling or promising equivalent fidelity.
- Synthetic-only managed protocol example, review, bounded local worker and explicit
  quarantined-workspace recovery. No upload, hosted service or paid execution is enabled.
- Public exact-ownership container retirement and automatic PostgreSQL shell retirement
  on stop, with verified data-volume reconstruction on start. Explicit disposable run/app
  completion modes remove their owned runtime automatically; protected and unknown state refuse.

### Fixed

- Doctor checks running database ports and PostgreSQL images through the same
  validated local Docker endpoint and configuration selected by the user. A
  private or nondefault connection no longer makes its own runtime appear foreign;
  remote, TLS, changed and unrelated selections still refuse.
- Supabase runtime health probes preserve that same validated Docker connection,
  so status and the editor no longer label a healthy private runtime unhealthy.

### Breaking changes

- New configurations and omitted lifecycle settings stop database targets after a run
  or application exit by default, preserving data volumes and reconstruction receipts.
  Explicit `keep-until-stop` remains available for actively owned hands-on testing.
- Upgrading from 1.x requires a deliberate major-version selection. To retain the
  previous lifecycle behavior, explicitly set both `lifecycle.run` and
  `lifecycle.open` to `keep-until-stop` before the next run. Existing explicit
  lifecycle choices remain unchanged; upgrading does not reset databases or remove
  volumes, baselines or recovery files.

## [1.3.0] - 2026-10-24

### Added

- Optional free local-user workload admission for participating `start`, `reset`,
  `run` and `migrate` lifecycle phases. Bounded waits, cancellation and explicit
  dead-holder metadata recovery do not interrupt another project or expire live
  owners. Read-only `workloads` reports participation, not available host/VM memory.
  Existing configurations and editor field metadata remain unchanged when omitted.
  Application proofs, interactive sessions and nonparticipating tools are outside
  this first lifecycle-only queue; this is not a distributed or hard-memory scheduler.

## [1.2.0] - 2026-10-24

### Added

- An optional `migrationImpact: 1` contract: offline `inspect impact` and explicitly
  confirmed `measure impact` for one selected, already-verified disposable local
  sandbox. Bounded read-only snapshot aggregates cover narrow supported row,
  populated/NULL, duplicate and foreign-key orphan counts; unsupported or incomplete
  evidence stays unknown. No pending migration is executed, no runtime is started
  or repaired, and no SQL, object names or row contents are returned. Counts are
  not sequential simulation, production prediction or a safety verdict. Existing
  project locking/cancellation is reused without adding a rehearsal gate or CLI fee.
- An optional versioned `inspect insights` contract for bounded, read-only static
  migration warnings. Findings bind to exact pending file bytes and the complete
  existing candidate digest, with fixed explanations and lexical locations.
  Unsupported, malformed or truncated analysis remains unknown; no detected
  warning is never SQL validity, database verification or a safety verdict.
- Project-local input bounds, unchanged leaf/directory identity checks and shared
  input hash binding. Inspection neither executes SQL nor starts an engine or
  contacts a database. Existing migration-plan v1 and failure diagnosis remain
  separate, unchanged contracts.

### Documentation

- Clarify reviewed PostgreSQL/application/full service dependencies and resource
  measurement limits without adding service exclusions or a new acceptance gate.
- Distinguish project runtime hooks from native migration-tool history support.

## [1.1.0] - 2026-10-21

### Added

- Optional read-only runtime privilege expectations for reviewed schemas, tables,
  sequences and exact function signatures. Required and forbidden effective access is
  separate from RLS, includes inherited and column-only permissions, and never repairs
  grants automatically. Existing policies without this field keep their behavior.
- Document explicit least-privilege Data API grants, forward-only correction and
  positive/negative API proofs for Supabase's October 30 opt-in table-exposure change.

### Fixed

- Record the Supabase provider in newly written runtime receipts, so inventory can
  distinguish recorded format/provider compatibility from unknown legacy provenance.
  Older receipts remain unknown rather than being silently rewritten or reverified.
- Bound newly generated Supabase project IDs to the provider's 40-character limit
  with a deterministic suffix. Preserve valid existing identities; reject invalid
  configured IDs without renaming or adopting resources.
- Align OS setup helpers with core's Node.js 22, 24 and 26 support. macOS/Linux
  helpers accept an explicit `REHEARSAL_NODE_PATH`, and missing-Node guidance points
  to version-manager selection or the official installer without installing an OS tool.
- Update compatible older CLI installations to the helper's exact current target
  instead of treating every 1.0.1-or-newer installation as already current.

## [1.0.2] - 2026-10-20

### Fixed

- Explain recognized PostgreSQL/Supabase migration failures with bounded native
  SQLSTATE evidence and safe syntax, schema, constraint, permission, connectivity
  and timeout guidance. Unsupported or ambiguous evidence remains unknown; raw
  SQL, provider details, credentials and private rows are not exposed.
- Preserve the original diagnosis across cleanup and bounded operation history so
  the CLI and editor can show the same failure after refresh. Failed operations
  never claim verification or unconditional rollback success.
- Optionally identify the exact approved PostgreSQL input file by hash, without
  inventing a failing SQL origin, line or column. Reject invalid UTF-8 before
  execution rather than submitting replacement-decoded bytes.
- Point recognized bind failures at the configured local ports, including safe
  Windows/WSL exclusion-inspection guidance. Do not infer a reservation from every
  denial or suggest terminating unknown listeners.
- Keep database-only command guidance separate from optional application launch.

### Documentation and distribution

- Add a main-tutorial existing-row constraint failure, reviewed backfill/fix and
  verification sequence, plus a same-project VS Code handoff and safe local-copy
  recovery for unsupported external npm links.
- Pair with Starter 0.1.22 for actionable persistent failures, safe exact-byte
  source opening, distinct command/database states and truthful recorded proof.
- Refresh the separate macOS, Linux and Windows/WSL 2 setup bundles to exact core
  1.0.2. Native Windows database execution remains unsupported.

## [1.0.1] - 2026-10-19

### Platform compatibility

- Keep macOS Intel/Apple Silicon and Linux execution distinct from Windows desktop
  access through WSL 2. Require the WSL project's Linux filesystem; document the
  preview's actual component and runtime limits rather than claiming every OS works.
- Verify installed package version/discovery on real desktop OS runners and exercise
  PostgreSQL/dependent targets in an owned Windows 2025 WSL2 Ubuntu distribution.
  Provision checksum-verified official Node and signed Docker Engine packages without
  Docker Desktop, a daemon TCP endpoint or new branch-protection requirements.
- Document native Windows runtime refusal and the Linux/Remote-WSL setup path; version,
  help and project discovery remain distinct from database-runtime support.

## [1.0.0] - 2026-10-17

### Stable compatibility

- Establish the documented CLI, configuration, policy, baseline, TypeScript and
  JSON contracts as the 1.x compatibility boundary. This preserves rc.10's database,
  authentication and restore behavior.
- Keep the complete MIT CLI free. The separately distributed Free Starter editor,
  future Pro plans and additional database families do not expand the core support
  matrix or change its safety boundaries.

### Fixed

- Report unknown CLI commands and options as invalid input (exit 2), rather than
  letting words in the input or help text misclassify them as migration or baseline
  failures. The command remains refused and supported-command help is retained.

## [0.1.0-rc.10] - 2026-10-17

### Fixed

- Interactive Ctrl+C and Ctrl+Z retire owned work without leaving an invoking npm
  job suspended. Terminal mode and input consumption are restored after cleanup;
  startup and unanswered migration confirmations cancel safely, and unrelated jobs
  are untouched.

### Documentation

- Stable promotion is evidence-based after owner review: complete the release and
  consumer acceptance checks rather than waiting a fixed number of calendar days.
  Exact-artifact, security, data-preservation and human publishing approvals remain.

## [0.1.0-rc.9] - 2026-10-17

### Fixed

- Wrong or stale source-access approval and review-required privacy drafts report
  actionable configuration refusals instead of internal failures. Source access,
  privacy review and baseline-preservation requirements are unchanged.

## [0.1.0-rc.8] - 2026-10-17

### Added

- Optional interactive update reminders, with explicit network consent, daily
  opening-session checks, defer/skip/disable choices and exact-version guidance.
  Machine commands remain network-free, custom installations stay manual-only,
  and no update installs automatically.

### Fixed

- Invalid positive-integer configuration settings and rejected configuration proposals
  report configuration failures rather than baseline or internal failures. Review
  remains non-writing, and unexpected faults retain their original failure category.

### Documentation

- Separate released VSIX installation, dashboard access, and updates from contributor
  setup and separately approved commercial launch requirements.
- Clarify that configured database and Storage data remain persistent and that no
  separate temporary Docker-helper ownership or cleanup capability exists today.
- Explain profile startup and resource measurements without equating cached-image
  container checks with a cold VM or whole-machine memory benchmark.

## [0.1.0-rc.7] - 2026-10-15

### Fixed

- Release approval checks accept GitHub form line endings without changing the exact
  owner, environment, operation, run, attempt, source or checksum bindings. Other text
  changes and stale or ambiguous approvals remain refused.

rc.6's tag and failed GitHub publication history are preserved; it was not published
to npm. rc.7 does not add or change database, application or environment behavior.

### Documentation

- The shared GitHub/npm README visibly links to both the source repository and npm
  package page.

## [0.1.0-rc.6] - 2026-10-15

### Fixed

- Release ancestry verification no longer requests a paginated comparison when the
  immutable source tag already points to the exact verified main commit. Older source
  commits still require bounded, unpaged ancestry evidence; incomplete responses remain
  refused. Human approval, provenance and immutable-tag protections are unchanged.

rc.5's GitHub candidate and tag are retained, but its npm publication stopped at the
read-only preflight. rc.6 carries the same product features and a new tested artifact;
no runtime or environment behavior was added during this publisher correction.

## [0.1.0-rc.5] - 2026-10-15

### Added

- Project-owned resource inventory, exact long-running-environment stop review, and
  individually selected unused-image cleanup. Volumes remain tied to reviewed runtime
  discard; other projects and the shared engine are protected.
- Friendly environment labels, protection, named display profiles, resource quotas and
  review schedules, with validated configuration metadata and fingerprint-bound proposals.
- Ordered migration review, baseline/privacy/authentication summaries, and bounded
  operation stages and recent receipts through public JSON contracts.
- Optional target-local resource provenance reports recorded baseline and migration
  digests, restore-writer version, and configured ports without claiming fresh
  verification, listening services or activity. Legacy receipts remain explicitly unknown.
- Environment classification separately reports ownership-proven creation, recorded
  format/provider compatibility, and age-based review due status. Missing verification
  does not mean a database was never created; differing writer versions do not imply
  incompatible data. Configured sandbox volumes remain persistent after workload stop.
- Opt-in, bounded graph sampling and measured distribution goals, with immutable
  post-sanitization fidelity evidence and required-goal refusal before activation.
- Lightweight Supabase service profiles and explicit required-service checks.
- Opt-in foreground sandbox idle shutdown using an explicit application-owned activity
  contract. Unknown or busy activity preserves workloads; no background daemon is added.
- A disposable PostgreSQL regression demo showing an empty-database migration pass,
  populated-data refusal, and verified recovery with a reviewed backfill.

### Fixed

- Partial startup and interrupted work clean up only workloads proved owned by the
  operation, preserving existing running environments, data and shared engines.
- Opted-in owned-engine shutdown checks for newly appeared workloads immediately before
  stopping and preserves a replacement ownership receipt from a later operation.
- Application startup refuses occupied local ports without replacing another process.
- Application and profile ports are checked across the complete configured topology;
  configuration proposals can explicitly bind a dependent edit to its parent graph.
- Application teardown retires its owned process group even after the launcher exits.
- Supabase startup diagnostics preserve safe service/health categories while withholding
  logs, credentials, URLs and private paths. Unknown causes stay unknown.
- Public JSON retains strictly false privacy attestations without exposing credentials;
  normalized shape policies can be safely validated repeatedly.
- Failed migrations retain their baseline/candidate phase instead of inferring it from
  earlier progress; summaries omit Node source excerpts and provider SQL output.
- Release preparation, publication and tag repair now refuse missing or ambiguous live
  repository/environment controls; prereleases preserve a stable `latest` version even
  when that version has build metadata.
- Read-only release CI drift-checks an owner-observed settings record when GitHub hides
  bypass metadata. Publication still requires an actual owner deployment review bound
  to the exact run, attempt, source, artifact and settings-record checksums.

These changes belong to rc.5, not the existing rc.4 artifact. Scheduled review is
not unattended cleanup, and container age is not proof of user inactivity.

## [0.1.0-rc.4] - 2026-10-11

### Added

- `discover --json` exposes a versioned, read-only Project Profile for editor clients,
  separating proven facts, evidence-backed suggestions, and decisions that remain with
  the user.
- Project discovery reports bounded application, package-manager, migration, target,
  runtime, baseline-retention, configuration, and local-address metadata without reading
  environment files, contacting databases, starting containers, or executing project code.
- Public TypeScript contracts now cover discovery results, retained baseline generations,
  application readiness, cleanup policy, and structured PostgreSQL and Supabase runtime
  state consumed by the Rehearsal VS Code extension.

### Changed

- Plans and status results expose the additional bounded metadata required for a
  project-aware editor experience while retaining core ownership of all safety checks and
  mutating operations.
- Documentation now includes the supported VS Code integration boundary, privacy model,
  compatibility floor, and safe automatic-refresh behavior.

## [0.1.0-rc.3] - 2026-10-10

### Added

- `status --json` now exposes bounded, target-scoped runtime state without requiring
  editor clients to parse human-formatted process output.
- `activity --json` reports idle, busy, stale, invalid, and unavailable project-operation
  state without exposing lock tokens, process arguments, credentials, or private paths.
- Supported mutating operations now have an explicit cancellation contract: owned child
  groups receive one bounded shutdown request, rollback and lock cleanup complete before
  exit `130`, and unrelated processes and Docker resources remain untouched.
- Root configuration can now choose `stop-after-run` for bounded automated checks and
  `stop-on-application-exit` for bounded hands-on sessions. Both modes stop only the
  configured Rehearsal targets while preserving database and Storage volumes, applied
  migrations, and sandbox edits for the next `start` or `open`.
- Plans, JSON results, terminal receipts, generated configuration comments, and the
  lifecycle guide now report the selected persistence mode and resulting runtime state.

### Changed

- Transient application and helper processes are cleaned up before an opted-in runtime
  stop after success, proof failure, readiness timeout, or supported interruption. The
  compatibility default remains `keep-until-stop` for both `run` and `open`.

### Fixed

- Read-only runtime inspection now works when a VS Code extension launches the CLI
  through Electron's executable in Node mode. That mode is preserved only for
  Rehearsal's nested runtime manager and is not exposed to project-owned commands.

## [0.1.0-rc.2] - 2026-10-09

### Changed

- Container-engine startup is now explicit by default. Rehearsal starts Colima only
  when a project deliberately enables `containerRuntime.autoStartColima`, reports that
  action, and never silently stops the shared engine.
- Package-managed Supabase containers use Docker's non-resuming restart policy after
  each start, preventing stopped Rehearsal stacks from waking merely because Docker or
  Colima restarts. Exact Supabase project labels keep the change inside the selected
  disposable target.
- Runtime diagnostics and a new lifecycle guide explain which commands need Docker,
  what remains running, and how to finish a low-memory local session without pruning or
  deleting persistent data.

### Fixed

- A stopped Colima VM no longer restarts from a default Rehearsal configuration.
- Independent Test Lab acceptance now reaps exact workspace-owned interactive children
  after success, failure, interruption, and timeout.

## [0.1.0-rc.1] - 2026-10-08

### Changed

- Promotes the exact beta.18 behavior and documented compatibility surface to the first
  release candidate. No runtime, configuration, policy, CLI, or public TypeScript
  capability changed after beta.18.
- Broad feature work is frozen while the release candidate completes two independent
  Test Lab passes, one final package-only consumer upgrade, and its observation window.

## [0.1.0-beta.18] - 2026-10-08

### Added

- A concise stability contract now defines the supported public surface, defects that
  block the first stable release, and the exact beta-to-RC-to-stable promotion gate.
- Automated release-policy tests cover beta, release-candidate, stable, malformed, and
  mismatched GitHub release metadata.

### Changed

- Protected OIDC publication now supports both prerelease and stable versions. Beta and
  release-candidate versions update `beta`; once a stable version exists they cannot
  replace `latest`. Stable publication updates `latest` without rewriting `beta`.
- npm channel selection lives only in the protected release workflow instead of static
  package metadata, and missing beta.16 and beta.17 changelog comparisons are restored.
- Vitest's locked patch release is updated from 5.0.2 to 5.0.3 after the complete CI
  matrix passed.

## [0.1.0-beta.17] - 2026-10-08

### Added

- `rehearsal identity connect` and the guided home screen now keep the sandbox app
  available during ordinary provider sign-in, detect exactly one approved verified local
  identity, show a redacted copied-account preview, and apply the existing exact claim
  after one deliberate confirmation. The app is reopened automatically with an honest
  fresh-session instruction; explicit `identity plan` and `identity claim` commands remain
  available for scripts.

## [0.1.0-beta.16] - 2026-10-08

### Changed

- The CLI now routes guided and scripted requests through focused typed command
  handlers and one result/output contract. The executable retains only process
  lifecycle, project locking, guided-loop coordination, and top-level error handling;
  command-session caches no longer live in public parsed flags.
- Configuration now passes through separate discovery, raw-schema validation,
  normalization, project-root path resolution, project detection, and starter-rendering
  modules behind the existing import path. Public declarations come from the same
  TypeScript source, including the new `NormalizedRehearsalConfig` type.
- Installed-consumer verification now shares one scenario catalog, artifact installer,
  isolated workspace boundary, process boundary, and persistent application-session
  helper. The complete release gate runs every scenario against one immutable tarball
  and records its exact version, SHA-256, tool environment, commands, timings, and
  results.
- Identity policy validation, deterministic claim planning, SQL generation, local Auth
  lookup, pure verification, and transactional execution now live in separate typed
  stages behind the unchanged public claim API. Generated reference SQL is independently
  testable, while only the executor can mutate the local database or Storage runtime.
- PostgreSQL and Supabase now share one typed runtime lifecycle engine for command
  dispatch, active-baseline loading, migration confirmation and receipts, runtime
  markers, and rollback. Candidate receipts are bound to their exact database target,
  while each driver retains its own ownership proof and database-specific behavior.
- Privacy policy types, recipe normalization, dependency validation, deterministic
  transforms, structured JSON, rule dispatch, row execution, and key handling now live
  in focused typed stages behind the unchanged public privacy import. An explicit closed
  registry covers every supported action and derivation without widening policy v2.

## [0.1.0-beta.15] - 2026-10-08

### Added

- A strict, no-emit TypeScript gate now checks the first shared runtime utilities and
  verifies that consumers can compile against Rehearsal's public configuration types.
- The documentation site now explains the supported TypeScript surface with examples
  that are compiled and checked against their rendered documentation source.
- All shipped implementation and executable-helper source now uses TypeScript. Clean
  builds emit Node-compatible ESM and declarations into the reviewed package boundary,
  and tests exercise that compiled output rather than an alternate source path.
- The published build omits repository-only JavaScript source maps while retaining
  runtime JavaScript and declarations, keeping the installed package compact.

### Fixed

- Packed onboarding chooses an available local port block for preserved configuration
  fixtures, so unrelated running Rehearsal projects cannot make the isolation test fail.

## [0.1.0-beta.14] - 2026-10-05

### Added

- Packed-package onboarding is now a required CI job. It covers fresh Supabase and
  PostgreSQL installs, beta.7 configuration preservation, missing credentials, occupied
  ports, malformed configuration, and non-destructive partial-setup recovery.
- The independent test lab can run the same first-install boundary against an exact
  candidate tarball before either database lifecycle.
- Installation and setup now report the exact active Rehearsal configuration path and
  explain when a supported existing nested config prevents root-file generation.
- Packed-package onboarding covers fresh, nested, existing-root, and repeated installs
  while proving reviewed configuration bytes are preserved.
- Privacy policy version 2 can explicitly treat nullable owners as non-matches and match
  an approved owner through any of a bounded list of pseudonymized identity columns.
- Bounded JSON unions classify each permitted root type, while JSON dictionaries require
  reviewed runtime-key formats, key actions, value recipes, and item/depth/byte limits.
- JSON dictionaries can restrict runtime keys to canonical signed integers within an
  explicit safe-integer range, preserving positive, negative, and reviewed zero keys
  without widening numeric maps to arbitrary text.
- Date shifting can explicitly preserve numeric epoch-millisecond representation,
  including inside structured JSON, while sharing a stable grouped offset with related
  epoch or ISO-string dates.
- Bounded scalar enums retain only explicitly reviewed structural strings, finite
  numbers, or booleans inside ordinary fields and nested JSON declarations, rejecting
  out-of-domain values without echoing them in diagnostics.
- Validated strings preserve bounded, case-sensitive structural codes from open domains
  using a package-owned portable alphabet, refusing credential-shaped and malformed
  text without consumer regexes, callbacks, or static identifier lists.
- Keyed hexadecimal and GTIN pseudonyms preserve reviewed database constraints, while
  fixed-width digest recipes derive fingerprints only from explicitly named sanitized
  columns and reject missing, excluded, duplicate, or cyclic inputs.
- A single GTIN recipe can declare reviewed `allowedLengths`, preserving each source
  value's 8-, 12-, 13-, or 14-digit shape and check digit even inside structured JSON.
- Keyed URL pseudonyms replace private HTTPS URLs with deterministic, bounded HTTPS
  loopback paths without retaining source hosts, paths, credentials, queries, or tokens.
- Bounded binding substitution can retain permitted surrounding text while replacing
  exact occurrences of a reviewed UUID with its corresponding keyed UUID pseudonym.
- External PostgreSQL readers can declare a bounded exact allowlist of provider-owned
  permission groups. Rehearsal verifies safe membership options, group attributes,
  nesting, view ownership, and the complete effective privilege surface.

### Documentation

- First-time users now have a short recovery table for interrupted setup, failed
  upgrades, port conflicts, missing OAuth credentials, and low Docker capacity.
- The configuration guide documents a safe manual move to the project root, separating
  config-file-relative JavaScript imports from project-root-relative Rehearsal paths.
- The sanitization guide documents nullable and multi-column ownership, heterogeneous
  JSON values, runtime-keyed dictionaries, keyed HTTPS replacements, bounded identity
  substitution, and their fail-closed boundaries.

### Fixed

- Source preparation now stores and reads each target's access receipt and owner-only
  reader credential under its configured baseline artifact directory. Nested and
  multi-target state roots no longer collide, and retirement refuses a receipt from a
  different target root.
- Supabase Storage source preparation now recursively traverses real folder placeholder
  entries while keeping the approved prefix, path, depth, object-count, per-object, and
  total-byte boundaries fail closed.
- Approved-owner selection now rejects non-finite numeric values in every declared
  owner column before choosing a privacy branch, including when another column already
  matches the approved owner.
- Pseudonymized canonical integer dictionary keys now share the same keyed identity
  mapping as numeric columns and nested numeric values using the same namespace, so
  runtime maps keep their reviewed cross-representation joins.
- External-reader membership mismatches now return a redacted, actionable source
  authorization refusal instead of an internal-failure diagnostic.
- All external-reader privilege, expiration, readable-surface, and security-definer
  denials now use the same `SOURCE_AUTHORIZATION_REFUSED` diagnostic and exit code 3.
- Identity claims now sequence PostgreSQL reads on their single transaction client,
  avoiding deprecated overlapping queries and remaining compatible with pg 9.

## [0.1.0-beta.13] - 2026-10-05

### Added

- Runtime and CI compatibility now cover maintained Node.js 22, 24, and 26 releases;
  Node.js 24 LTS remains the recommended default and release-build runtime.
- Source access policies can use an externally provisioned, database-expiring
  PostgreSQL reader without administrator credentials. Rehearsal binds canonical export
  view definitions, verifies the complete approved read surface and deny controls, and
  never changes or retires provider-owned source objects.
- `rehearsal --version`, its conventional `-V` alias, and `rehearsal version` now
  report the installed package version without requiring project configuration.
- Privacy policy version 2 can use one reviewed identity-aware path mapping for both
  database references and physical Storage destinations. Owner prefixes stay in the
  environment, review plans retain only their hashes, and unsafe or mismatched paths
  fail closed.
- Related timestamps can share a named deterministic date-shift group, preserving their
  ordering and duration without consumer callbacks.
- The baseline verification corpus now exercises two unrelated target schemas, a
  10,003-row packed-package stream, concurrent row/schema/ledger changes, malformed and
  truncated results, connection loss, low disk, interruption, and deterministic
  fixed-key output.

### Fixed

- Baseline preparation now rejects missing, negative, overflowing, malformed, or
  oversized PostgreSQL estimate and cursor results before activation. Every preparation
  failure preserves the active baseline, removes private staging, and leaves an edited
  runtime untouched.
- Approved-owner UUID columns are no longer confused with PostgreSQL sequence-backed
  identities. Restore checks the actual local schema before resetting a sequence, while
  genuine numeric identity columns retain correct next-value behavior.
- A failed Storage transfer now recursively restores write permission only within its
  owned staging tree, removes that incomplete generation, and preserves the original
  safe preparation error instead of replacing it with a cleanup error.
- Storage preparation now records a canonical media type from reviewed object metadata,
  removing response-only parameters such as a text charset that local bucket MIME
  allowlists reject during restore.
- Container startup and health failures are now classified as runtime dependency
  failures and include safe Docker/Colima capacity context instead of being mislabeled
  as migration verification failures.

## [0.1.0-beta.12] - 2026-10-04

### Added

- Supabase projects can declaratively configure local Google or GitHub OAuth in
  `rehearsal.config.mjs`. Rehearsal derives the credential allowlist, injects only the
  ignored owner-only environment values, and generates the exact loopback callback in
  the disposable runtime without tracking secrets. Local signup requires an explicit
  acknowledgment and is enabled only in that generated runtime copy.
- Branded, responsive documentation is now hosted on GitHub Pages with searchable
  navigation, light and dark themes, and automatic deployment from `main`.
- The documentation home page and packaged README show the live monthly npm download
  count and link directly to the npm package.
- Packed-package onboarding acceptance now proves both fresh root-config creation and a
  real beta.11 upgrade that preserves the user's existing configuration byte for byte.

### Changed

- The packaged README now links prominently to the hosted documentation, npm package,
  and issue tracker. Package homepage metadata also points to the hosted documentation.
- GitHub Pages publishing uses the current Node.js 24 action generations without legacy
  runtime warnings.
- `rehearsal init` now calls out important optional settings that are available but not
  enabled before showing the current installed-release template.

### Fixed

- Existing Google or GitHub provider sections can transition to declarative ownership
  without editing the tracked Supabase template. Rehearsal replaces only a compatible
  section in the disposable runtime copy, while `doctor` refuses ambiguous or
  safety-weakening provider settings before reset.
- Multi-target plain-text plans now print each declarative OAuth callback, and `init`
  advertises the declarative replacement even when a project still uses legacy provider
  fields.

## [0.1.0-beta.11] - 2026-10-03

### Added

- Privacy policy version 2 now supports hashed approved-owner bindings, conditional
  approved/other-owner transformations, bounded JSON arrays, nested recipes, and
  explicitly optional object fields without consumer sanitizer callbacks.
- Local npm installs now create a validated, commented project-root
  `rehearsal.config.mjs`, dedicated local runtime configuration, and additive safe ignore
  entries when exactly one consumer application can be proven. Guided setup remains the
  tested recovery path when lifecycle scripts are disabled or a workspace is ambiguous.
- Copied-account association accepts explicit verified-email provider allowlists and
  hashed provider-subject matchers for supported Supabase identities. Google, GitHub,
  and email sign-in now share one review-and-confirm claim workflow.

### Changed

- Setup is idempotent, supported custom config paths are preserved, `.gitignore` updates
  use an exclusive lock and atomic replacement, and `rehearsal init` shows the current
  release template without replacing an existing config.

### Fixed

- Identity plan JSON no longer serializes the raw approved email or provider subject;
  only the environment-variable name and reviewed SHA-256 receipt leave the process.

## [0.1.0-beta.10] - 2026-10-03

### Added

- `rehearsal open` starts and verifies the configured runtime stack, launches the normal
  application with declared local environment mappings, and keeps it available for
  hands-on testing until interrupted.
- The guide now offers **Open the sandbox app** after a runtime exists.

### Changed

- Persistent application sessions stop only their owned application process group on
  `Ctrl+C`, `Ctrl+Z`, terminal close, or termination. The database and Storage runtime
  stay running with local changes preserved across later sessions.

### Fixed

- `rehearsal open` keeps interruption handling active throughout application teardown,
  so an npm-forwarded `Ctrl+C` cannot terminate the CLI early or orphan the app.

## [0.1.0-beta.9] - 2026-10-02

### Added

- Primary configurations may declare isolated dependent database targets. Rehearsal
  validates unique ownership boundaries, combines migration approval, orders lifecycle
  actions, runs project-owned preparation and proofs, and previews cleanup across the
  complete stack.
- A packed-package two-target PostgreSQL fixture proves source-to-read-model preparation,
  positive and negative assertions, reverse shutdown, and exact cleanup without a
  project-owned container engine.
- A separately opted-in, exact-digest PostgreSQL source-access lifecycle with scoped
  temporary roles/views, deny checks, owner-only credentials, and exact retirement.
- Bounded coherent baseline refresh with executable privacy policy version 2, stable
  keyed pseudonyms, atomic activation, capacity limits, and drift/interruption safety.
- Approved Supabase Storage inventory/transfer with bucket-prefix, size, path, version,
  and exact-byte controls.
- Declarative runtime prerequisites and structural checks, plus exact local identity
  association without application callback patches.
- Package-owned application startup, local environment mapping, readiness, child-process
  teardown, and meaningful positive/negative HTTP proof orchestration.
- An exact-preview `refresh` command that builds a verified replacement first, resets the
  complete local runtime stack, rolls back on runtime failure, and only then prunes the
  specifically reviewed old baseline generations.

### Changed

- Shipped source, runtime adapters, repository-only verification, and tests now use a
  domain-based layout with documented placement rules and contract checks.
- Generated configs include a commented dependent-target example, and the documentation
  explains that avoiding server errors is not a sufficient positive-path proof.
- Generated configs explain the optional standalone policy paths, direct local runtime
  environment mappings, and application readiness contract.
- Source, privacy, runtime, identity, onboarding, and security documentation now describe
  the package-owned declarative workflow and its separate authorization boundaries.

### Fixed

- Supabase restores now install declared schemas and extensions before restoring
  extension-dependent objects, preserve the original `public` schema privilege baseline,
  and add declared triggers only after their functions exist.
- Supabase runtime environments now include a validated loopback-only database URL and
  standard PostgreSQL variables for package-owned commands.
- Identity claims can safely replace complete signup defaults, require application role
  references, remap declared text/JSONB and Storage object paths, and verify token-hook
  claims while refusing edited or independent local account data.
- Baselines and restore checks now identify relations by schema and table, default old
  records to `public`, and restore same-named tables in separate schemas independently.
- Identity claims can preserve immutable audit authorship while transferring the active
  account, and retain only the synthetic Auth actor required by that history.
- Storage path transfer now copies through the local Supabase API, verifies exact bytes,
  rolls back staged copies on database failure, and removes the old physical objects
  only after the database commit succeeds.
- Identity Storage scopes now accept restored objects whose owner is unset, refuse
  conflicting owners, and verify the destination owner before rewriting application
  paths.
- Runtime-policy seeds may explicitly follow a named identity association, so later
  verification checks the transferred key without recreating an obsolete placeholder
  role.
- Failed project proofs always report their exit status and bounded output byte counts
  without echoing arbitrary project logs.
- State-changing commands now use a project-wide operation lock and detect replacement
  of the installed Rehearsal package while an operation is running.
- Identity claims now refuse to rewrite copied Storage paths when referenced physical
  objects are missing.

## [0.1.0-beta.8] - 2026-10-02

### Fixed

- Lifecycle commands now preserve an explicit `--config=<path>` through runtime
  selection and execution. A command cannot silently operate on the default config's
  baseline, runtime identity, ports, or cleanup target instead.

## [0.1.0-beta.7] - 2026-10-02

### Added

- A concise roadmap prioritizes real-project acceptance, easier baseline onboarding,
  and another ordinary PostgreSQL project before further database expansion.
- A preview-first cleanup command for old baseline generations, the current project's
  disposable runtime, and explicitly selected older unused Supabase images. Applying a
  cleanup requires the exact digest from its preview.
- First-run setup now generates a fully populated, commented configuration that explains
  safe defaults, project-specific checks, and optional local-only settings in place.

### Changed

- Rehearsal now respects user-owned Colima CPU, memory, and disk settings. Projects may
  configure Colima auto-start and baseline retention in `rehearsal.config.mjs`.

### Fixed

- Beta publishing now updates both npm's `beta` and `latest` tags after registry
  verification, keeping the package page and default install on the newest reviewed
  beta. A protected manual repair path fixes existing tag drift without storing an npm
  token or choosing an arbitrary version.

## [0.1.0-beta.6] - 2026-10-02

### Changed

- Beginner documentation now follows one guided path, defines unfamiliar terms where
  they first appear, provides a disposable PostgreSQL tutorial, and keeps advanced detail
  in focused reference pages.
- Pressing `Ctrl+Z` at an interactive guide prompt now exits Rehearsal cleanly instead
  of suspending the process and leaving it attached to the terminal.
- Database lifecycle selection now goes through a closed runtime-driver boundary while
  preserving Supabase as the backward-compatible default. This created the safe,
  testable seam used by the PostgreSQL target without changing existing configurations.
- The installed-package proof now chooses an available local port block and a unique
  project identity, so local verification does not collide with another Rehearsal run.

### Added

- An ordinary PostgreSQL runtime target with guided setup, loopback-only Docker
  isolation, exact migration receipts, baseline restore, application proof, lifecycle
  commands, and a separate installed-package integration proof.
- PostgreSQL setup refuses implicit image downloads and Supabase-only Storage baselines,
  uses a fresh random local password per runtime, and requires exact Rehearsal ownership
  labels before removing resources.

### Fixed

- Plain-terminal nested menus now print their choices before asking for a number,
  including database selection, discovered baseline inputs, and runtime management.

## [0.1.0-beta.5] - 2026-10-01

### Added

- Scalable policy review with explicit table-level safe defaults, suggested structural
  exceptions, per-table summaries, and real-PTY coverage of the bulk-review journey.
- Bounded project-local discovery for baseline records, migration ledgers, and optional
  Storage manifests, plus a value-free structural preflight before activation.
- A guided `Get help` action and scriptable `rehearsal support` report with tool
  versions, readiness statuses, privacy guarantees, and a direct bug-report link.

### Changed

- Guided policy review can classify ordinary columns in bulk as synthetic replacements
  while keeping likely identifiers, relationships, and timestamps selected for
  individual review. The saved policy still records every required column decision.
- The baseline guide offers detected inputs instead of requiring memorized paths,
  validates referenced Storage files up front, previews counts without row values, and
  returns to the guide with an actionable message when validation fails.
- Beta support no longer requires users to assemble environment details by hand; the
  generated report omits project paths, row values, credentials, migration SQL, and
  baseline identifiers and remains available before setup is complete.

## [0.1.0-beta.4] - 2026-10-01

### Added

- A persistent guided session with polished terminal prompts, interactive policy review,
  concise runtime receipts, expandable technical details, and real-PTY regression tests.

### Changed

- Guided menus now place the next recommended action first and automatically re-inspect
  project state after every completed step while preserving plain and non-TTY modes.

## [0.1.0-beta.3] - 2026-10-01

### Added

- A state-aware interactive home screen that guides setup, baseline preparation,
  migration review, runtime management, verification, and cleanup without requiring
  users to memorize commands.
- A safe `setup` workflow that previews and creates a dedicated local Supabase config,
  chooses an available port block, updates protective ignore rules, and summarizes
  readiness without overwriting project files.
- A schema-only `baseline prepare` workflow that generates a fail-closed policy draft
  with explicit `REVIEW REQUIRED` decisions and never prints source row values.
- Interactive confirmation of the exact candidate migration set plus friendly progress
  and timing while a rehearsal runs.

### Changed

- Human output now recommends the next useful action, uses compact first-run readiness
  summaries, respects `NO_COLOR` and `--plain`, and renders singular counts correctly.
- Bare `rehearsal` opens the guide only in a terminal and remains noninteractive and
  script-safe when standard input or output is redirected.

### Fixed

- Setup detects unsupported Node.js versions before writing, ignores ports occupied by
  Docker or SSH forwarding, and rechecks its selected ports immediately before commit.
- Generated project identifiers are bounded to values accepted by the local runtime.

### Security

- Reviewed sanitization policy bytes are checksum-bound to the active baseline and are
  revalidated during planning and runtime restore.
- Draft or incomplete sanitization policies cannot be activated as baselines.

## [0.1.0-beta.2] - 2026-09-15

### Fixed

- Generate `rehearsal.config.mjs` so first-time initialization works in both CommonJS
  and ESM projects instead of failing when a fresh npm project declares CommonJS.
- Report the exact table and represented-migration counts after creating a synthetic
  baseline instead of rendering missing result fields as `undefined`.
- Keep the copyable getting-started migration bytes identical to its migration-ledger
  example so the documented runtime replay passes exact-history verification.
- Install the current prerelease through npm's `beta` tag so new projects do not resolve
  the superseded bootstrap release from npm's historical `latest` tag.

### Security

- Removed the completed first-package bootstrap credential path. All future publication
  uses the package's trusted GitHub Actions OIDC publisher and cannot read an npm token.

## [0.1.0-beta.1] - 2026-09-14

### Changed

- Moved the unpublished beta package from the unavailable `@rehearsal` organization to
  the project-owned `@rehearsal-db/core` package name.
- Limited the one-time first-package credential to `0.1.0-beta.1`; `0.1.0-beta.0`
  remains an unpublished, superseded GitHub release record.

## [0.1.0-beta.0] - 2026-09-14

### Added

- Versioned strict configuration and safe initializer contract.
- Doctor, immutable explain/dry-run plan, baseline inspection, and migration inspection.
- Verified run, start, migrate, reset, status, stop, discard, and runtime verification
  commands with exact candidate confirmation.
- Versioned human/machine result model, stable exit categories, and recursive redaction.
- Independent synthetic Supabase fixture with valid and deliberately invalid migrations.
- Deny-by-default sanitization coverage validation and generic KEEP, PSEUDONYMIZE,
  REPLACE, EXCLUDE, and DERIVE operation primitives.
- Public baseline, migration, schema, diagnostic, process-environment, and local-service
  library entry points for project-owned tooling.
- Approachable quick start, tutorial, configuration, security, sanitization, source,
  baseline, adapter, command, troubleshooting, release, support, and contribution guides.
- Protected verification CI, dependency updates, issue templates, package auditing, and
  dormant tokenless trusted-publishing configuration.
- Two-stage release preparation that hashes and uploads the exact npm tarball before a
  protected human approval gate, then verifies the same registry bytes and executable.
- A copyable synthetic onboarding path with matched migration, policy, data, and ledger
  examples plus explicit expected output and recovery guidance.
- A direct comparison with backups, staging, seed data, database branches, and
  migration-only tools, plus explicit beta support, typing, cost, and storage boundaries.
- Standalone repository language that removes source-project history, activates the
  security and compatibility policies, and matches the repository's available support
  channels.
- GitHub Actions upgraded to their Node.js 24 runtime generations before publication.

### Security

- Version 1 permits loopback targets only and cannot enable hosted access or outbound
  networking.
- Child processes use allowlisted environments rather than ambient hosted credentials.
- Package contents are scanned for runtime artifacts, source data, private application
  identifiers, credential formats, and hosted connection strings.
- The one-time first-package credential is limited to the first publishable beta; future
  publication uses short-lived trusted OIDC, and every release tag must already exist on
  protected `main`.

[Unreleased]: https://github.com/Ddupasquier/rehearsal-db/compare/v2.3.1...HEAD
[2.3.1]: https://github.com/Ddupasquier/rehearsal-db/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v2.2.1...v2.3.0
[2.2.1]: https://github.com/Ddupasquier/rehearsal-db/compare/v2.2.0...v2.2.1
[2.2.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/Ddupasquier/rehearsal-db/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v1.3.0...v2.0.0
[1.3.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v1.0.2...v1.1.0
[1.0.2]: https://github.com/Ddupasquier/rehearsal-db/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/Ddupasquier/rehearsal-db/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.10...v1.0.0
[0.1.0-rc.10]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.9...v0.1.0-rc.10
[0.1.0-rc.9]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.8...v0.1.0-rc.9
[0.1.0-rc.8]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.7...v0.1.0-rc.8
[0.1.0-rc.7]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.6...v0.1.0-rc.7
[0.1.0-rc.6]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.5...v0.1.0-rc.6
[0.1.0-rc.5]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.4...v0.1.0-rc.5
[0.1.0-rc.4]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.3...v0.1.0-rc.4
[0.1.0-rc.3]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.2...v0.1.0-rc.3
[0.1.0-rc.2]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-rc.1...v0.1.0-rc.2
[0.1.0-rc.1]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.18...v0.1.0-rc.1
[0.1.0-beta.18]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.17...v0.1.0-beta.18
[0.1.0-beta.17]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.16...v0.1.0-beta.17
[0.1.0-beta.16]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.15...v0.1.0-beta.16
[0.1.0-beta.15]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.14...v0.1.0-beta.15
[0.1.0-beta.14]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.13...v0.1.0-beta.14
[0.1.0-beta.13]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.12...v0.1.0-beta.13
[0.1.0-beta.12]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.11...v0.1.0-beta.12
[0.1.0-beta.11]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.10...v0.1.0-beta.11
[0.1.0-beta.10]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.9...v0.1.0-beta.10
[0.1.0-beta.9]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.8...v0.1.0-beta.9
[0.1.0-beta.8]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.7...v0.1.0-beta.8
[0.1.0-beta.7]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.6...v0.1.0-beta.7
[0.1.0-beta.6]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.5...v0.1.0-beta.6
[0.1.0-beta.5]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.4...v0.1.0-beta.5
[0.1.0-beta.4]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.3...v0.1.0-beta.4
[0.1.0-beta.3]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.2...v0.1.0-beta.3
[0.1.0-beta.2]: https://github.com/Ddupasquier/rehearsal-db/compare/v0.1.0-beta.1...v0.1.0-beta.2
[0.1.0-beta.1]: https://github.com/Ddupasquier/rehearsal-db/releases/tag/v0.1.0-beta.1
[0.1.0-beta.0]: https://github.com/Ddupasquier/rehearsal-db/releases/tag/v0.1.0-beta.0
