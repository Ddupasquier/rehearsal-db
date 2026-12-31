# Baselines

A baseline is the immutable starting point for a rehearsal: reviewed data, schema and
migration-history evidence. Reset restores this starting point; runtime edits do not
change the baseline.

## Required inputs

The records and SQL-ledger examples below cover timestamped PostgreSQL/Supabase history.
Native tools retain their own ledger and identity formats; do not flatten or convert them:
[Prisma 7](configuration.md#native-prisma-migrations),
[Prisma 8 RC](configuration.md#native-prisma-8-migrations) and
[Drizzle](configuration.md#native-drizzle-migrations).
[SQLite](sqlite.md#migration-history) instead uses a reviewed local database and
owner-declared current-file checksums, rather than reconstructed historical SQL bytes.

### Records

Records use NDJSON: one complete JSON object per line. Each object names a table and one
safe row.

```json
{ "table": "widgets", "row": { "id": 1, "name": "Synthetic Widget" } }
```

`public` is the default schema. Name another schema explicitly when needed:

```json
{
  "schema": "app_api",
  "table": "publication_products",
  "row": { "id": 1 }
}
```

Use the same optional `schema` on that table in the sanitization policy. Rehearsal keeps
same-named tables in different schemas separate. An undeclared schema or table is
rejected.

Use synthetic or reviewed sanitized values. A `.json` array is not NDJSON and will be
rejected.

### Migration ledger

Rehearsal reads every `.sql` file in the migration folder as a migration named
`YYYYMMDDHHMMSS_name.sql`: a 14-digit version, an underscore and a name. A migration
that enters a baseline may use only letters, digits, underscores and hyphens in its
name, such as `20260101000000_create-widgets.sql`. Keep other SQL files out of the folder.

The ledger is a JSON array in migration order:

```json
[
  {
    "version": "20260101000000",
    "name": "create_widgets",
    "statements": [
      "create table public.widgets (id bigint primary key, name text not null)"
    ]
  }
]
```

Each entry must match the version, name, order, and SQL represented by the historical
migration. A malformed entry is refused with its row number and the field to fix. Equivalent-looking SQL is not enough. Generate this evidence with reviewed
project tooling for a real migration history; do not reconstruct a large ledger by hand.

### Sanitization policy

The policy records the approved treatment of every included table and column. The guide
can create a shape-only draft from the records and walk you through its review. A draft
with undecided fields cannot become a baseline. See [Sanitization](sanitization.md).

### Storage manifest (optional)

Supabase projects may include a bounded set of approved local Storage files. Plain
PostgreSQL projects do not support Supabase Storage. Every file is checksum-verified and
must remain inside the project.

## Draft the first baseline

For a Supabase project, or a PostgreSQL project with plain SQL, Prisma Migrate 7,
Prisma 8, Drizzle, Knex or TypeORM migrations (Prisma, Drizzle and Knex from Core
2.11.0, TypeORM from Core 2.18.0),
`baseline draft` writes all three inputs from your migrations, so a first baseline needs
no hand-written files:

```bash
npx @rehearsal-db/core baseline draft --through=20260101000000
npx @rehearsal-db/core baseline draft --through=20260101000000 --write
```

`--through` names the last migration the baseline already includes; later migrations
become rehearsal candidates. For PostgreSQL, the draft starts a throwaway container from
`postgresql.image` with no published port. For Supabase, it starts a throwaway local
stack under its own project ID on your configured ports, and the Supabase CLI applies
the migrations, so stop the project's Rehearsal runtime first if it runs. Either way the
draft applies those migrations, adds three synthetic rows per table and then removes
everything it started. It never connects to your database or a hosted project. Tables
your migrations already fill keep their rows and get no synthetic ones. Tables or
columns whose names are not lowercase are left out, because a policy cannot name them.
Supabase drafts add rows only to your own schemas, not to `auth`, `storage` or other
Supabase-managed schemas. Columns that reference `auth.users(id)` point at synthetic
Auth users, and the restore creates those users.

Prisma Migrate 7 and Drizzle drafts apply each migration's SQL file in the same
throwaway container; they never run Prisma or drizzle-kit. For Prisma, `--through`
takes a migration folder such as `20260101000000_init` or its 14-digit version. For
Drizzle, it takes a journal entry's tag or SQL file name. Later migrations stay pending
as candidates. Prisma tables and columns need lowercase storage names (`@@map` and
`@map`), as for any baseline.

Knex and TypeORM migrations are code and Prisma 8 migrations are compiled operations,
so only their own tool can apply them. For these, the draft runs that tool in the same
isolated runner a rehearsal uses, against the throwaway container, which it then
publishes on a random port bound to `127.0.0.1` only. Your project's runtime
prerequisites run where a rehearsal runs them. Knex and TypeORM get a private copy
holding just the migrations through `--through` and your support files, and for TypeORM
the source maps and declarations beside those migrations. `--through` takes a migration
file name, with or without `.cjs` for Knex or `.js` for TypeORM's built files, and later
files stay candidates. A Prisma 8 baseline holds the whole compiled graph, so
`--through` must name its newest migration folder. Knex's, TypeORM's and Prisma 8's own
tables never become records.

`--write` creates `rehearsal/migration-ledger.json` (for plain SQL, each migration's
SQL exactly as applied; for Prisma and Drizzle, the rows the tool keeps in its own
ledger table for those migrations; for Knex, TypeORM and Prisma 8, the ledger the tool recorded
when the draft ran it; for Supabase, the statements the Supabase CLI recorded),
`rehearsal/synthetic-data.ndjson` and, only when none exists, the configured policy with
every column `KEEP`, with the native cutoff for Prisma, Drizzle, Knex, TypeORM and Prisma 8. A
native ledger records the throwaway database the draft built, not yours.
That policy covers the synthetic records only; review it before you use real data. An
existing policy is never changed: the preview lists the columns it is missing. Then
run the printed `baseline create` command.

### Drafts for another config

Those paths are for the config Rehearsal finds without `--config`. From Core 2.22.1, a
draft for any other config, such as a
[dependent database](configuration.md#dependent-databases), writes its records and
ledger to a folder named after its config file, so it never meets another config's
drafted files:

```bash
npx @rehearsal-db/core baseline draft --config=rehearsal.publication.config.mjs --through=20260101000000 --write
```

This writes `rehearsal/publication/migration-ledger.json` and
`rehearsal/publication/synthetic-data.ndjson`, and the `baseline create` command it
prints names the same config. A config file named `rehearsal.config.mjs` in a folder of
its own takes that folder's name, so
`infrastructure/rehearsal/publication/rehearsal.config.mjs` drafts into
`rehearsal/publication/` too. A name that can't be a folder name is refused; rename the
file `rehearsal.<name>.config.mjs`. The privacy policy still goes to that config's
`baseline.sanitizationPolicy`, so give each config its own. SQLite drafts put their two
files in the same folder; see [SQLite](sqlite.md#draft-the-first-baseline).

## Create a baseline

The guided action is recommended:

```bash
npx @rehearsal-db/core
```

For automation, use explicit safe local paths:

```bash
npx @rehearsal-db/core baseline create \
  --records=rehearsal/sanitized-data.ndjson \
  --ledger=rehearsal/migration-ledger.json
```

Add `--assets=rehearsal/assets.json` only when using approved Supabase Storage files.
Rehearsal validates everything and shows counts before activation. These commands read
project-local files only.

The separately enabled `baseline refresh` command can stream a reviewed source through
privacy policy version 2. It stages a private generation, verifies capacity, counts,
checksums, source schema, migration evidence, privacy coverage, and drift, then switches
the active symlink atomically. Failure or interruption removes the staged generation and
preserves the prior active baseline and edited runtime.

## Why historical migrations are locked

The baseline records the exact ordered historical migration files. If a file keeps the
same timestamp but its bytes change, Rehearsal reports modified history instead of
treating it as a new candidate. New migrations must form an ordered suffix after the
baseline cutoff.

## What reset does

`reset` removes only the exactly labeled local runtime, rebuilds the represented schema,
loads the safe rows, restores approved Storage files when present, and verifies counts and
relationships. A failed restore cannot produce a successful receipt.

Owned integer SERIAL and identity sequences resume beyond the restored IDs in their
configured direction; empty tables use the sequence's configured start. This reconstructs
counters from the sanitized rows, not the source database's historical sequence state.
Explicit IDs before the sequence's permitted range use its configured start; IDs
beyond the available range in its advancing direction refuse restoration rather
than changing the sequence bounds.
Columns without an owned sequence and generated expression columns are not reset as counters.

The baseline itself never changes during normal use. Runtime edits persist until you
reset or discard that runtime.

## Review metadata without exposing rows

`rehearsal inspect baseline --json` reports the verified generation, timestamps, migration
boundary and exact policy/data hashes. Its optional `review` section lists approved
schema/table names with row and transformation counts, excluded tables, declared
relationships and Storage bucket totals. It never includes private rows, transformation
recipe values, object paths, credentials or source connection URLs.

The VS Code **Data & auth** page presents this evidence and the decisions still owned by
you. A configured source policy is not permission to contact a source; inspection makes
no source connection. Declared foreign keys are not runtime verification, and references
to excluded tables receive a review warning. Changing scope requires reviewing the
tracked policies and a new native preparation plan. Baseline replacement remains a
separately confirmed, rollback-safe core operation.

Older core releases may not provide detailed scope. The extension explains that limit
instead of treating missing Storage or relationship evidence as zero.

## Storage and privacy

Baseline files can still be sensitive after sanitization. Rehearsal stores them under the
ignored `.rehearsal/` directory with checksums and read-only files. Keep them off shared
drives, use encrypted disks, retain them only as long as needed, and never commit them.
Generation folders stay writable by you, so `rm -r` or a file manager can delete one
without a permission change; Rehearsal verifies every file against the manifest before
using a generation.

Whenever Rehearsal writes to a `.rehearsal/` directory, for any target, it makes sure the
directory contains a `.gitignore` with `*`, so Git ignores everything inside even when the
project's own `.gitignore` does not list it. Rehearsal never changes an existing
`.rehearsal/.gitignore` and refuses one that is a symbolic link. `rehearsal doctor` warns
when Git tracks files in the directory or does not ignore it.

## Native Drizzle baseline format

The separate [Drizzle integration](configuration.md#native-drizzle-migrations)
uses format 4. `nativeMigrations` records the pinned producer/toolchain binding;
`drizzleHistory` records ordered native entries, the raw journal receipt and source
ledger provenance. The cutoff is `{kind:"drizzle",idx,when,tag}`. It holds the journal
entries the source ledger records as applied; when later entries are pending, its
journal is the committed journal cut to those entries. It never regenerates history.
Later consent binds the current whole journal and installed toolchain; baseline
prefix comparison preserves the native semantic entries and SQL hashes. This is
not an automatic conversion of older baseline formats or an editor-support claim.

## Native Prisma 8 baseline format

The [Prisma 8 integration](configuration.md#native-prisma-8-migrations)
adds format 7 alongside Prisma Migrate 7.10.1's existing format 3. It does not
convert an older baseline. The explicit cutoff is
`{kind:"prisma8",migrationHash,to}`; neither hash is a timestamp.

`migrations` retains one semantic receipt per migration edge, so candidate counts
remain migration counts. `prisma8History` separately binds the ordered compiled
edge metadata, raw manifest/operations/snapshot receipts and reviewed source
marker/ledger. The source graph must be completely applied at baseline creation,
because the compiled head contract and refs name the newest migration.
All historical edge and endpoint-snapshot bytes must remain unchanged when a
candidate is appended. The current head contract and toolchain are reviewed again
for execution; they need not equal the historical producer's head or toolchain.

Reset replays the represented graph using the pinned SDK into the proven owned
PostgreSQL target before restoring sanitized rows. The source database is never a
runtime target. See the configuration contract for release status, exact RC
versions, lowercase identifier requirements and unsupported graph features.

## Native Knex format

The isolated [Knex integration](configuration.md#native-knex-migrations)
(Core 2.10.0 and later) uses format 5 and a native `{kind:"knex",name:"FILE.cjs"}` cutoff. `knexHistory`
retains ordered migration entries, all reviewed code/support-file receipts and the
native source ledger's `id`, `name`, `batch`, `migration_time` provenance. Serial-ID
and batch gaps are legitimate; replay identity is the ordered native filename,
not a fabricated timestamp or SQL statement ledger. The native ledger provides
**no historical applied-file checksums**. Current bundle hashes protect reviewed
bytes from subsequent drift but cannot attest originally applied bytes.

The ledger may stop before the newest migration files, as in a pull request that adds
migrations: the baseline holds the ones it records, and later files stay rehearsal
candidates. Its cutoff must name the last recorded file, and Rehearsal checks this
before consuming rows or writing artifacts. Migration modules and nested support bytes
are copied exactly; no source file or history is regenerated. Native execution may produce different
batch/serial values and migration timestamps when replaying that same filename
prefix. Fresh replay does not reproduce historical batch grouping or times;
data-dependent migration behavior may differ from its original production run. Existing SQL formats
1/2, Prisma format 3 and Drizzle format 4 are unchanged; older consumers must refuse
format 5 instead of treating JavaScript as SQL. A source version does not establish
execution qualification; review the exact published release for its verified scope.

Knex on MySQL or MariaDB keeps the same cutoff and `knexHistory` in
[format 10](#mysql-baseline-format), with the engine's own block.

## Native TypeORM format

The isolated [TypeORM integration](configuration.md#native-typeorm-migrations), which
is new in Core 2.18.0, uses format 8 and a native
`{kind:"typeorm",name:"FILE.js"}` cutoff that names the built file. `typeormHistory`
keeps the ordered migration entries, every reviewed code receipt and the source ledger's
`id`, `timestamp` and `name`. The baseline's migration receipts name the migration
modules only; their source maps, declarations and support files are kept byte for byte
in the code bundle. A migration the ledger hasn't recorded stays out of the baseline,
together with its source maps and declarations, and remains a candidate. As with Knex,
the ledger provides **no historical applied-file checksums**: the bundle hashes protect
the reviewed bytes from later drift but can't attest the bytes originally applied.
Replaying the baseline records new ledger ids. Core 2.17.0 and older refuse format 8
instead of treating JavaScript as SQL.

TypeORM on MySQL or MariaDB keeps the same cutoff and `typeormHistory` in
[format 11](#mysql-baseline-format), with the engine's own block.

## MySQL baseline format

A [MySQL](mysql.md) or [MariaDB](mysql.md#mariadb) baseline, new in Core 2.20.0, uses
format 9. Its manifest carries a `mysql` block that names the engine
and version (`mysql` and `8.4`, or `mariadb` and `11.8`) and the `sql_mode` and
collation the rows were made under. A rehearsal refuses a server whose `sql_mode` or
collation differs. Format 9 holds only plain SQL migrations and rows: no native
migration tool history, Storage assets or production schema. The PostgreSQL and
Supabase targets refuse a format 9 baseline, and Core 2.19.0 and older refuse it as an
unknown format instead of restoring MySQL rows into PostgreSQL. The MySQL target refuses
a MariaDB baseline and the MariaDB target a MySQL one, by name: make a baseline on the
engine the project runs.

From Core 2.21.0, a baseline of
[Knex migrations](mysql.md#knex-migrations) on either engine uses format 10. It carries
the same `mysql` block, a Knex binding that names the mysql2 driver and the engine, and
the `knexHistory` of the [native Knex format](#native-knex-format): the ordered
migration entries, every reviewed code receipt and the source ledger's `id`, `name`,
`batch` and `migration_time`. Its cutoff is `{kind:"knex",name:"FILE.cjs"}`, and its
rows never include `knex_migrations` or `knex_migrations_lock`. A binding made for one
engine is refused on the other, and Core 2.20.0 and older refuse format 10 instead of
treating JavaScript as SQL.

From the same release, a baseline of [TypeORM migrations](mysql.md#typeorm-migrations)
on either engine uses format 11. It carries the same `mysql` block, a TypeORM binding
that names the TypeORM release, the mysql2 driver and the engine, and the
`typeormHistory` of the [native TypeORM format](#native-typeorm-format): the ordered
migration entries, every reviewed code receipt and the source ledger's `id`,
`timestamp` and `name`. Its cutoff is `{kind:"typeorm",name:"FILE.js"}`, and its rows
never include `migrations`. A binding made for one engine or TypeORM release is refused
on another, and Core 2.20.0 and older refuse format 11 instead of treating JavaScript
as SQL.

A project's target refuses a baseline that holds another kind of migrations than its
configuration reads: recreate the baseline after moving between plain SQL, Prisma or
Drizzle files, Knex and TypeORM.

Reset replays the baseline's own copies of its migrations on an empty database, then
loads the rows with foreign-key checks off and unique checks on. With Knex or TypeORM,
the isolated worker replays them, and the restricted migration account loads the rows;
the administrator doesn't touch what the migrations made. Neither engine can
switch triggers off, so they are dropped for the load, recreated in their original order
under their own `sql_mode`, and their definitions are compared afterwards. Every
foreign key and each table's row count are checked after the load. `AUTO_INCREMENT`
counters continue after the highest restored id, as InnoDB sets them.
