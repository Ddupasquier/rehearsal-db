# Test SQLite migrations before you deploy

This walkthrough is for apps that keep their data in a SQLite file. Rehearsal copies a
reviewed SQLite file from your project, builds safe sample data from it and restores
that into its own separate file, so a rehearsal needs no Docker, database server or VM.
SQLite rehearsals read plain `.sql` migration files, and from Core 2.17.0
[dbmate](dbmate.md#sqlite-projects) and [Flyway](flyway.md#sqlite-projects)
files too, and from Core 2.19.0 [Cloudflare D1](d1.md),
[Drizzle Kit](drizzle.md#sqlite-projects) and
[Prisma Migrate](prisma-7.md#sqlite-projects) folders.

SQLite requires **Core 2.3.0 or later** and **Starter 0.1.29 or later** for editor
review. The [released capability catalog](capabilities.md) records current downloads;
the requirements below remain specific to this SQLite integration.

SQLite runs directly in the selected Node executable. Rehearsal snapshots a reviewed
local source, builds a fresh sanitized baseline, and restores it into a separate
owned file. It does not need a database server, Docker, or a VM.

| Find your next step     |                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------- |
| Set up                  | [Requirements](#requirements) · [Configuration](#configuration)                   |
| Prepare data            | [Privacy decisions](#privacy-decisions) · [Migration history](#migration-history) |
| Use the sandbox         | [Run](#run) · [Keep or remove data](#keep-or-remove-data)                         |
| Understand the boundary | [Supported scope](#supported-scope) · [Failure recovery](#failure-recovery)       |

## A failure an empty file hides

SQLite can't add `NOT NULL` to an existing column, so the usual migration rebuilds the
table and copies the rows across:

```sql
CREATE TABLE notes_new (id INTEGER PRIMARY KEY, body TEXT, owner_id INTEGER NOT NULL);
INSERT INTO notes_new (id, body, owner_id) SELECT id, body, owner_id FROM notes;
DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;
```

On a new, empty file there is nothing to copy and the migration passes. The file your
users have holds older notes without an owner, and SQLite stops at the copy:

```text
NOT NULL constraint failed: notes_new.owner_id
```

Rehearsal runs the migration against a safe copy of a real file, so you find those rows
before you ship the update.

## Requirements

- A Node.js release that bundles a qualified SQLite with the native backup,
  authorizer and defensive APIs. Node.js ships its own SQLite, so updating Node.js
  can change it:

  | Core              | Qualified SQLite | Node.js releases checked                    |
  | ----------------- | ---------------- | ------------------------------------------- |
  | 2.6.0 and earlier | 3.53.4           | 24.21.0, 26.10.0                            |
  | 2.7.0 and later   | 3.53.4 or 3.54.1 | 24.21.0, 26.10.0; 24.22.3, 24.23.0, 26.13.1 |

  Node.js 22 lacks the authorizer API. SQLite 3.53.4 is qualified on macOS arm64
  with Node.js 24.21.0; SQLite 3.54.1 on macOS arm64 with VS Code 1.149's
  Node.js 24.22.3 and on Ubuntu x64 with Node.js 24.22.3 and 26.13.1. Other SQLite
  versions are refused.

- A local filesystem supporting SQLite locks and stable file-creation identities.
  Other operating systems, including native Windows, remain unqualified for this SQLite slice.
- The system `lsof` at `/usr/sbin/lsof` on macOS or `/usr/bin/lsof` on Linux and
  WSL 2, for exact open-handle checks before reset/discard. `doctor` and `try` check
  that same file whatever `PATH` holds. Unknown inspection results refuse those
  operations.
- The system `ps` inspector for bounded observations of the owned worker's memory.
- A project-local SQLite source, an explicit SQL migration directory, reviewed
  privacy decisions, and an application proof command.

`rehearsal database capabilities --json` reports this target's capabilities separately
from backend availability. `rehearsal doctor` checks the executable actually running
the command. Neither command installs a runtime. VS Code inspection uses its own
executable, which must pass the same binding checks.

### After a Node.js or VS Code update

If SQLite is refused after an update, `rehearsal doctor` names the Node.js and
SQLite versions it found (Core 2.7.0 and later). Run Rehearsal with a Node.js
release from the table above, for example through your version manager. Existing
baselines stay valid: any qualified SQLite can restore them. The VS Code extension
uses VS Code's own Node.js; VS Code 1.149 bundles SQLite 3.54.1, which needs
Core 2.7.0 and Starter 1.1.1 or later.

## Configuration

Create an explicit `rehearsal.config.mjs`. The source path names the original input;
Rehearsal never uses it as the application sandbox. Review every example path and
command for your project.

`rehearsal setup --target=sqlite` drafts this file from Core 2.8.0. Without
`--target`, `setup` and `init` choose SQLite when they find a SQLite file in the
project root or in `data/`, `db/`, `database/`, `prisma/`, `storage/` or `var/`, or
when Prisma or Drizzle is configured for SQLite, and no Supabase or PostgreSQL
configuration is present. The draft has CHECK comments for the source file, the SQL
migration folder and the variable your application reads for its database path.
From Core 2.17.0, a
[dbmate or Flyway folder](configuration.md#migration-format-detection) becomes
`migrationDirectory` and `migrationFormat`, with a CHECK when a rehearsal would refuse
its file names. From Core 2.19.0, a wrangler configuration with
`d1_databases` does the same for [Cloudflare D1](d1.md), with the local D1 file as the
source, and a SQLite Drizzle or Prisma configuration does it for
[Drizzle Kit and Prisma Migrate](configuration.md#migration-format-detection), with the
local file the configuration names. golang-migrate files, a PostgreSQL package or a
migration tool keep setup on PostgreSQL. `setup` does not write privacy decisions or the migration ledger;
[`baseline draft`](#draft-the-first-baseline) drafts both.

```js
export default {
  schemaVersion: 1,
  project: { name: "sqlite-example" },
  runtime: { target: "sqlite", projectId: "sqlite-example-rehearsal" },
  sqlite: {
    sourceDatabase: "data/development.sqlite",
    migrationDirectory: "migrations",
    maximumBytes: 64 * 1024 * 1024,
    timeoutSeconds: 10,
  },
  baseline: {
    artifactDirectory: ".rehearsal",
    sanitizationPolicy: "rehearsal/sqlite-policy.json",
  },
  application: {
    startCommand: "npm run dev",
    proofCommand: "npm test",
    requiredServices: ["database"],
    environmentVariables: { DATABASE_PATH: "primary:SQLITE_DATABASE_PATH" },
  },
};
```

The application must read `DATABASE_PATH` in this example; replace the destination
name with your application's file-path variable. The source reference
`primary:SQLITE_DATABASE_PATH` selects Rehearsal's private connection export.
Do not map the source database or inherit a production connection instead.

The initial target is standalone: no dependent targets, database ports, container
settings, project runtime adapters, hosted access, Auth or Storage. SQLite source,
version and budget fields require manual configuration review in the editor.

`sqlite.expectedVersion` is optional. Core 2.6.0 accepts only `"3.53.4"`; later
releases also accept `"3.54.1"`, and the value does not restrict which qualified
SQLite runs.

## Draft the first baseline

`baseline draft` gets a new project to its first baseline without hand-written files.
Name the last migration the baseline should already include, as its file name or its
14-digit version:

```sh
npx @rehearsal-db/core baseline draft --through=20260102000000
```

It never opens your database. It builds a new one from your migrations through that
migration, under the same rules as a rehearsal, then adds three synthetic rows per
table: values come from the column names and types, `CHECK (column IN (...))` lists
and defaults, and references point at rows that exist. Tables your migrations already
fill, such as reference data, are left as they are. A table whose constraints no
generated value satisfies stays empty, and the preview says so.

The preview shows the ledger, the rows and the privacy policy, and writes nothing. Add
`--write` to create:

- `rehearsal/sqlite-ledger.json`: each migration through `--through` and its SHA-256.
  Later migrations become rehearsal candidates.
- `rehearsal/synthetic.sqlite`: the synthetic records.
- The configured privacy policy, only when none exists, with every column `KEEP`,
  because every drafted value is synthetic. Review it before you use real data, and
  change sensitive columns to `REPLACE`. An existing policy is never changed; the
  draft lists the columns it is missing.

`--write` never overwrites a file. Then create the baseline from the drafted files;
`baseline create` accepts `rehearsal/synthetic.sqlite` as well as `sqlite.sourceDatabase`:

```sh
npx @rehearsal-db/core baseline create --records=rehearsal/synthetic.sqlite --ledger=rehearsal/sqlite-ledger.json
```

Those are the default config's paths. A draft with `--config` for another config, such
as `rehearsal.notes.config.mjs`, writes both files to `rehearsal/notes/` instead, and
the `baseline create` command it prints names that config. That config's
`baseline create` accepts its own drafted records, not another config's; see
[Drafts for another config](baselines.md#drafts-for-another-config).

## Privacy decisions

The SQLite policy is engine-specific. It must list every ordinary table and column
in the snapshot exactly once. A missing decision refuses baseline creation.
`baseline prepare` does not draft SQLite policies and refuses SQLite projects with
`BASELINE_PREPARE_TARGET_UNSUPPORTED` (exit 2). Write this file by hand, or let
[`baseline draft`](#draft-the-first-baseline) draft it for synthetic records.

```json
{
  "policyVersion": 1,
  "engine": "sqlite",
  "tables": [
    {
      "name": "accounts",
      "columns": [
        { "name": "id", "action": "KEEP" },
        {
          "name": "email",
          "action": "REPLACE",
          "value": "redacted@example.test"
        }
      ]
    }
  ]
}
```

`KEEP` is an explicit decision to retain a value. `REPLACE` uses a reviewed constant
string, number or null; constraints still apply. This slice does not implement
SQLite pseudonymization, derivation, source shaping or ORM-specific privacy rules.
Review source data and schema before preparation. Schema definitions, including
defaults and trigger bodies, are retained; column decisions do not rewrite SQL
literals.

When a decision breaks a constraint in the copy, `baseline create` refuses with
`SQLITE_POLICY_CONSTRAINT` (exit code 2). The failure names the table, the columns
involved and their decisions, and the constraint: `UNIQUE`, `PRIMARY KEY`, `NOT NULL`,
`CHECK`, `FOREIGN KEY` or a `STRICT` column type. It never shows values. Because `REPLACE` gives every row the
same value, a `UNIQUE` column in a table with more than one row needs `KEEP`. A refused
attempt removes its own files.

Snapshotting uses SQLite's [native backup API](https://www.sqlite.org/backup.html),
including committed data in an active [WAL](https://www.sqlite.org/wal.html).
A raw snapshot is private and temporary; the activated baseline is rebuilt into a
new database from the reviewed logical values. Deleting a sensitive value from a
copied database would not establish that its old pages were sanitized. Read-only
WAL access can update SQLite shared-memory bookkeeping; it does not promise
byte-identical source `-shm` contents.

## Migration history

Use ordered `YYYYMMDDHHMMSS_name.sql` files, with only letters, digits, underscores
and hyphens in the name. Rehearsal reads every `.sql` file in the folder and skips
other files. Supply a JSON ledger containing the exact filename and SHA-256 of each
current file represented by the source, in order:

```json
[
  {
    "filename": "20260101000000_create_accounts.sql",
    "sha256": "REPLACE_WITH_THE_REVIEWED_CURRENT_FILE_SHA256"
  }
]
```

This is **owner-declared history with current-input checksums**. It does not recover
the historical bytes originally applied by another tool. Do not guess a represented
prefix. An empty array declares that no current migration file is represented.
ORM history import and automatic source-ledger discovery are not included;
[`baseline draft`](#draft-the-first-baseline) writes this ledger for the migrations
through the one you name.

Rehearsal records its own subsequent migration history transactionally in the
reserved `_rehearsal_sqlite_history` table. Source databases containing that reserved
name and migrations accessing it refuse. Changed baseline-prefix files also refuse.

With `sqlite.migrationFormat: { kind: "dbmate" }`, Rehearsal runs only each file's up
blocks and also writes dbmate's `schema_migrations` rows in the same transaction. That
table must list exactly the ledger's migrations in the baseline records, and `verify`
checks it after every rehearsal. See
[dbmate with SQLite](configuration.md#dbmate-with-sqlite).

With `sqlite.migrationFormat: { kind: "flyway" }`, Rehearsal runs each versioned file as
it is and writes Flyway's `flyway_schema_history` rows in the same transaction, checksums
included. The rows in the baseline records must match the ledger's migrations and their
current files, and `verify` checks them after every rehearsal. See
[Flyway with SQLite](configuration.md#flyway-with-sqlite).

With `sqlite.migrationFormat: { kind: "d1" }`, Rehearsal runs each numbered file as
wrangler does and inserts its name into D1's `d1_migrations` table in the same
transaction. The names in the baseline records must match the ledger's migrations in
order, and `verify` checks them after every rehearsal. See the
[D1 walkthrough](d1.md) and [Cloudflare D1 migrations](configuration.md#cloudflare-d1-migrations).

With `sqlite.migrationFormat: { kind: "drizzle" }`, Rehearsal reads Drizzle Kit's
`meta/_journal.json`, runs each section of each file as drizzle-orm does and records the
file's SHA-256 and journal time in Drizzle's `__drizzle_migrations` table in the same
transaction. The rows in the baseline records must match the ledger's migrations and
their current files, and `verify` checks them after every rehearsal. Foreign keys are
off while the files run, as with Drizzle's libsql driver; from Core 2.21.0, add
`driver: "better-sqlite3"` when that driver applies your migrations, and they stay on.
See [SQLite projects](drizzle.md#sqlite-projects) and
[Drizzle with SQLite](configuration.md#drizzle-with-sqlite).

With `sqlite.migrationFormat: { kind: "prisma" }`, Rehearsal reads each folder's
`migration.sql` in name order, runs it as Prisma's `migrate deploy` would, and records a
finished row with the folder name and the file's SHA-256 in Prisma's `_prisma_migrations`
table in the same transaction. The rows in the baseline records must match the ledger's
migrations and their current files, and `verify` checks them after every rehearsal. See
[SQLite projects](prisma-7.md#sqlite-projects) and
[Prisma Migrate with SQLite](configuration.md#prisma-migrate-with-sqlite).

## Run

Using the matching reviewed installation, prepare the reviewed source and ledger:

```sh
rehearsal baseline create --records=data/development.sqlite --ledger=rehearsal/sqlite-ledger.json
rehearsal doctor
rehearsal explain
rehearsal candidates --json
```

Before the first baseline exists, `candidates`, `explain`, `run`, `status`, `verify`,
`reset` and `discard` stop with `SQLITE_BASELINE_MISSING` (exit code 4) and the same
guidance as `doctor`.

`run` and `open` start the application and run its proof, so `doctor` also checks that
the `npm`, `pnpm` or `yarn` scripts named by `application.startCommand` and
`application.proofCommand` exist.

Review the returned candidate digest and exact files. Pass that digest explicitly:

```sh
rehearsal run --confirm-candidates=REVIEWED_DIGEST
```

`run` restores the verified baseline, applies the confirmed SQL suffix, verifies
integrity and foreign keys, and uses the existing application proof/readiness flow.
The SQL suffix and its native history update share one transaction. User SQL cannot
disable the required settings, load extensions or attach another database.

Rehearsal runs each migration one statement at a time, as SQLite itself does. When a
statement fails, `run` stops with `SQLITE_MIGRATION_FAILED` (exit code 6) and names
the file, the statement number (counted as SQLite reads them), the line where the
statement starts, SQLite's result code, such as `SQLITE_ERROR` or
`SQLITE_CONSTRAINT_UNIQUE`, and a fixed reason, such as a missing table or column.
`error.context.migration` holds the same fields, and the final line names the file.
SQLite's own message is not shown because it can contain values. All of the run's
migrations roll back together, and the next `run` restores the baseline first.

## Keep or remove data

| Command                          | SQLite meaning                                                           |
| -------------------------------- | ------------------------------------------------------------------------ |
| `open`                           | Enable the verified owned file and launch the configured application.    |
| `start`                          | Verify and restore the private connection export without resetting data. |
| `stop`                           | Retire Rehearsal's connection export and preserve the database file.     |
| `verify`                         | Check the actual owned file, native history, schema and constraints.     |
| `reset --confirm-candidates=…`   | Replace only the proven sandbox with its verified baseline.              |
| `discard --confirm-candidates=…` | Remove only the proven owned sandbox files. Baselines remain.            |

The sandbox is created by the first `run` or `reset`. Before that, `start`, `open`,
`stop`, `verify`, `migrate` and `discard` stop with `SQLITE_SANDBOX_MISSING` (exit
code 9) and say how to create it; `status` reports it as stopped. A sandbox belongs to the
configuration, baseline and migration files it was built from. After you edit
`rehearsal.config.mjs`, create a new baseline, or change an already-applied migration,
`status`, `start`, `open`, `stop`, `verify` and `migrate` stop with
`SQLITE_SANDBOX_STALE` (exit code 7) and leave the old sandbox as it is. Run `run` or
`reset` to rebuild it from the current baseline.

Baselines, the sandbox file and the connection export all live under `.rehearsal/`.
Whenever Rehearsal writes there, it adds `.rehearsal/.gitignore` with `*` if the file is
missing, so Git ignores these files; `discard` leaves it in place with your baselines.
`rehearsal doctor` warns if Git tracks or does not ignore the directory.

Get a current digest with `rehearsal candidates --json` before reset/discard, including
when no migration is pending. Close applications holding the sandbox before destructive
actions. Rehearsal refuses unknown files, replaced identities, aliases and unproven
open-handle state.

SQLite has no separate database daemon to stop. File-enabled/paused status describes
Rehearsal's connection export, not every connection another application might hold.
Application code remains trusted project code; mapping a database path is not an OS
sandbox against another process running as the same user.

## Supported scope

The initial slice covers ordinary tables, foreign keys on Rehearsal connections,
transactions, indexes, triggers, integer/real/text/blob/null values, consistent source
WAL snapshots and the declared SQL history. Applications must enable foreign keys
on their own connections too. Snapshot rebuilding preserves `user_version` and
`application_id`; both participate in the schema binding. User migration SQL may
not change these values through a PRAGMA.

Migration SQL can use `ALTER TABLE` to rename a table, including the usual
rebuild-then-rename pattern, and to add, rename or drop a column. This includes
`STRICT` tables and added columns with a `CHECK` constraint from Core 2.13.1; earlier
releases refuse `ADD COLUMN` there. Rehearsal applies
the migration SQL and its history update in one transaction, so migration SQL may
not contain PRAGMAs (including `PRAGMA foreign_keys=OFF`), transaction statements
such as `BEGIN`, `COMMIT` or `SAVEPOINT`, or temporary tables, views or triggers.

Addressable implicit rowids are preserved. A rowid table that shadows all three
rowid aliases and has no `INTEGER PRIMARY KEY` is refused rather than silently
renumbered.

Unsupported: encrypted databases, loadable extensions, attached databases, virtual
tables or generated columns, ORM-native migration adapters, PostgreSQL static SQL analysis,
Supabase services and mixed/dependent targets. Source WAL snapshots are supported
within this slice, but changing the sandbox to WAL mode is not qualified.
Unexpected runtime sidecars are retained
rather than adopted by filename. Moving or replacing owned files invalidates their
receipt; source and unproven files are preserved.

Source and sandbox files plus known sidecars are checked against the configured
byte budget (default and maximum 64 MiB), with a database-page limit on writes.
These checks are not a continuous filesystem quota. Migration inputs, row counts,
schema size, output and native-job execution time also have finite bounds; the job
deadline is not a completion promise for the entire CLI workflow.

**Worker memory is supervised, not hard-capped.** The selected binding disables
SQLite memory accounting, so `hard_heap_limit` readback cannot enforce a native
ceiling. Rehearsal instead uses sampled process-memory supervision. Its fixed
worker RSS budget is 256 MiB, with 100 ms between
bounded system observations and one observation at a time. An excess or an unreadable live
observation interrupts the owned worker and retains recovery. Allocation can
overshoot between observations; this is not an OS memory quota or a whole-machine
budget. The separate 128 MiB JavaScript heap setting also excludes native allocations.

## Failure recovery

A baseline attempt that fails for a reason other than a policy refusal keeps its folder
in `.rehearsal/sqlite/generations/` for review. The folder can hold a private copy of
the source database. The failure names the folder, and `rehearsal doctor` lists
unfinished attempts without affecting readiness. Delete them when you no longer need
them; no rehearsal uses them.

Before dispatch, the manager exclusively creates a rollback journal and records its
held file identity in a dirty receipt. A failed or interrupted migration keeps that
receipt; ordinary start/migrate/verify refuse it. After confirmed worker closure,
SQLite may have removed the original journal during commit or rollback. If it remains,
it must still match the preclaimed identity. A real interrupted write can leave a hot
journal; its presence is not permission to adopt another file with that name.

Review the failure and current digest before an explicit reset. Rehearsal verifies a
staged baseline copy and rechecks old-file ownership and open handles before replacing
the sandbox. Source databases and baselines remain untouched. Discard likewise removes
only proven owned leaves. Unknown files or sidecar replacements refuse deletion.

A pending or unconfirmed worker prevents automatic reset/discard even when a process
or open handle is not currently observed. Preserve the receipt and files for separate
closure/recovery review. Unexpected corruption of a supposedly healthy journal or
database also remains a refusal, not automatic corruption repair. No failure message
by itself proves SQL rollback or successful cleanup.

SQLite format **6** and status schema **2** are negotiated through
`sqliteTarget: 1` and `databaseCapabilities: 1`. Existing PostgreSQL/Supabase formats
and status schema 1 retain their meanings; format 5 remains separately reserved.
Public status exposes an opaque embedded-file binding, not the database's absolute
path. See [compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
and [security](security-model.md).

## Official documentation

- [SQLite documentation](https://www.sqlite.org/docs.html)
- [The Node.js `node:sqlite` module](https://nodejs.org/api/sqlite.html)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Rehearse every pull request](ci.md)** — The GitHub Action rehearses SQLite migrations from committed records.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column in your sample data.
- **[Fix a problem](troubleshooting.md)** — Clear fixes for common setup and runtime problems.
