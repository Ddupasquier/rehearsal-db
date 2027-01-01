# What Rehearsal can do

Rehearsal applies database migrations to sample data and runs your tests. Choose your
migration tool below to find the right walkthrough.

## At a glance

| Area                            | What Rehearsal offers                                                                                                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Databases                       | PostgreSQL, Supabase, SQLite files, MySQL 8.4 and MariaDB 11.8                                                                                                                                                         |
| Migrations                      | Plain SQL on all five. PostgreSQL also supports Prisma Migrate 7, Prisma 8 RC, Drizzle Kit, Knex, TypeORM, dbmate, golang-migrate and Flyway; SQLite also supports dbmate, Flyway, D1, Drizzle Kit and Prisma Migrate. |
| Terminal and VS Code            | Review pending migrations and run them locally. Core rejects hosted targets. Check your [app and test settings](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env) too.                           |
| Optional [GitHub Action](ci.md) | Runs automatically on a GitHub-hosted runner with synthetic or reviewed, sanitized inputs you commit.                                                                                                                  |
| Data                            | Start with fictional rows. [Preparing data from a real source](production-source.md) requires separate approval.                                                                                                       |
| Cost                            | Core is MIT-licensed. Starter is free indefinitely for personal and commercial development.                                                                                                                            |

## 1. How do you write your migrations?

A **migration** is a file that changes your database's structure. Pick the tool that
writes yours:

- **[Prisma Migrate 7](prisma-7.md)** — Folders in `prisma/migrations`, each with a `migration.sql`. PostgreSQL and SQLite.
- **[Prisma 8 release candidate](prisma-8.md)** — Compiled migrations in `migrations/app`. PostgreSQL.
- **[Drizzle Kit](drizzle.md)** — SQL files plus a `meta/_journal.json`. PostgreSQL and SQLite.
- **[Knex](knex.md)** — JavaScript migration files. PostgreSQL, MySQL and MariaDB.
- **[TypeORM](typeorm.md)** — Migration classes your build compiles to JavaScript. PostgreSQL, MySQL and MariaDB.
- **[dbmate](dbmate.md)** — SQL files with `-- migrate:up` and `-- migrate:down` blocks. PostgreSQL and SQLite.
- **[golang-migrate](golang-migrate.md)** — Pairs of `.up.sql` and `.down.sql` files. PostgreSQL.
- **[Flyway](flyway.md)** — Versioned SQL files named like `V20260101000000__name.sql`. PostgreSQL and SQLite.
- **[Cloudflare D1](d1.md)** — Numbered SQL files applied by `wrangler d1 migrations apply`. SQLite.
- **[Plain SQL files](#2-plain-sql-which-database)** — `.sql` files you write yourself, or that Supabase creates. Next, pick your database.

### Not sure which you use?

Look for these in your project:

| If your project has…                                                       | You use…                |
| -------------------------------------------------------------------------- | ----------------------- |
| `prisma/migrations/` with a `migration_lock.toml`                          | Prisma Migrate 7        |
| `migrations/app/` and `migrations/snapshots/`                              | Prisma 8                |
| A migrations folder with `meta/_journal.json`                              | Drizzle Kit             |
| A `knexfile` and a Knex migrations folder                                  | Knex                    |
| Files named like `1714000000000-RequireEmail.ts`                           | TypeORM                 |
| `.sql` files with `-- migrate:up` and `-- migrate:down` lines              | dbmate                  |
| Files named like `20260101000000_name.up.sql` and `.down.sql`              | golang-migrate          |
| Files named like `V20260101000000__name.sql`                               | Flyway                  |
| A `wrangler.toml`, `wrangler.json` or `wrangler.jsonc` with `d1_databases` | Cloudflare D1           |
| `supabase/config.toml` and `supabase/migrations/`                          | Supabase with plain SQL |
| A database file your app opens, such as `app.db` or `.sqlite`              | SQLite with plain SQL   |
| A folder of files named like `20260101000000_name.sql`                     | Plain SQL on PostgreSQL |

## 2. Plain SQL: which database?

- **[PostgreSQL](postgresql.md)** — A private PostgreSQL database in Docker, for timestamped `.sql` files.
- **[Supabase](supabase.md)** — A private local Supabase stack, including sign-in and file storage.
- **[SQLite](sqlite.md)** — A database file. No Docker needed.
- **[MySQL](mysql.md)** — A private MySQL 8.4 database in Docker, for timestamped `.sql` files.
- **[MariaDB](mysql.md#mariadb)** — A private MariaDB 11.8 database in Docker, for the same files. It is its own target, with its own baselines.

### Every combination

Prisma, Drizzle, Knex, TypeORM, dbmate, golang-migrate and Flyway work with PostgreSQL. Supabase uses plain SQL files, MySQL and MariaDB plain SQL, Prisma Migrate or Drizzle Kit files, or Knex or TypeORM migrations, and SQLite plain SQL, dbmate, Flyway, Cloudflare D1, Drizzle Kit or Prisma Migrate files.

| Migrations written with          | PostgreSQL                       | Supabase                   | SQLite                                     | MySQL                                                 | MariaDB                                               |
| -------------------------------- | -------------------------------- | -------------------------- | ------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------- |
| Plain SQL files                  | [Walkthrough](postgresql.md)     | [Walkthrough](supabase.md) | [Walkthrough](sqlite.md)                   | [Walkthrough](mysql.md)                               | [Walkthrough](mysql.md#mariadb)                       |
| Prisma Migrate 7.10.1            | [Walkthrough](prisma-7.md)       | Not supported              | [Walkthrough](prisma-7.md#sqlite-projects) | [Walkthrough](mysql.md#prisma-and-drizzle-migrations) | [Walkthrough](mysql.md#prisma-and-drizzle-migrations) |
| Prisma 8.0.0-rc.25               | [Walkthrough](prisma-8.md)       | Not supported              | Not supported                              | Not supported                                         | Not supported                                         |
| Drizzle Kit 0.31.11              | [Walkthrough](drizzle.md)        | Not supported              | [Walkthrough](drizzle.md#sqlite-projects)  | [Walkthrough](mysql.md#prisma-and-drizzle-migrations) | [Walkthrough](mysql.md#prisma-and-drizzle-migrations) |
| Knex 3.3.0                       | [Walkthrough](knex.md)           | Not supported              | Not supported                              | [Walkthrough](mysql.md#knex-migrations)               | [Walkthrough](mysql.md#knex-migrations)               |
| TypeORM 1.1.4 and 0.3.31         | [Walkthrough](typeorm.md)        | Not supported              | Not supported                              | [Walkthrough](mysql.md#typeorm-migrations)            | [Walkthrough](mysql.md#typeorm-migrations)            |
| dbmate 2.39.0 files              | [Walkthrough](dbmate.md)         | Not supported              | [Walkthrough](dbmate.md#sqlite-projects)   | Not supported                                         | Not supported                                         |
| golang-migrate 4.20.1 files      | [Walkthrough](golang-migrate.md) | Not supported              | Not supported                              | Not supported                                         | Not supported                                         |
| Flyway 13.15.0 files             | [Walkthrough](flyway.md)         | Not supported              | [Walkthrough](flyway.md#sqlite-projects)   | Not supported                                         | Not supported                                         |
| Cloudflare D1 (wrangler 4.177.0) | Not supported                    | Not supported              | [Walkthrough](d1.md)                       | Not supported                                         | Not supported                                         |

MongoDB, Microsoft SQL Server and other databases aren't supported yet. A hosted database address is
never a rehearsal target.

## 3. Where do you want to work?

- **[In the terminal](getting-started.md)** — The guided menu and commands. Works for every setup.
- **[In VS Code](vscode.md)** — Review pending migrations and confirm the run from the dashboard.
- **[On pull requests](ci.md)** — A GitHub Action rehearses each pull request's migrations.
- **[From your own scripts](typescript.md)** — Public TypeScript types and versioned JSON results.

## 4. What do you need next?

- **[Try a sample](commands.md#try-a-sample-rehearsal)** — Run the bundled SQLite demo with a supported Node.js 24 or 26 build, `lsof` and `ps`.
- **[Learn by breaking something](tutorial.md)** — Rehearse, break and fix a migration in a throwaway project.
- **[Keep personal data out](sanitization.md)** — Decide what happens to every column in your sample data.
- **[Use a copy of real data](production-source.md)** — A separate, approved step through a temporary, restricted reader.
- **[Test your app, not just the database](standalone-workflow.md)** — Run your tests and open your app on the rehearsed database.
- **[Manage Docker resources](runtime-lifecycle.md)** — Start, stop, verify, reset and clean up local databases.
- **[Fix a problem](troubleshooting.md)** — Clear fixes for common setup and runtime problems.

## Published release snapshot

Core and Starter have independent versions and distribution channels. Each entry is verified in its own channel.

| Component            | Version    | Official distribution and notes                                                                                                                                                   |
| -------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core CLI             | **2.22.1** | [npm](https://www.npmjs.com/package/@rehearsal-db/core/v/2.22.1) · [GitHub release](https://github.com/Ddupasquier/rehearsal-db/releases/tag/v2.22.1)                             |
| Free VS Code Starter | **1.4.5**  | [Marketplace](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db) · [GitHub VSIX](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v1.4.5) |

Core is MIT-licensed. Included Starter features are free indefinitely for personal and
commercial development without an account, card or trial. See [Updates](updating.md)
for origin verification, compatibility and upgrade instructions.

## Everything in detail

The tables below list every released feature, with a link to the guide for each.

### Core · prepare a useful, safe copy

| Capability                    | What is included                                                                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project setup                 | Guided discovery, Doctor, safe scaffolding, [first-baseline drafts](baselines.md#draft-the-first-baseline), custom paths and [typed configuration](configuration.md)                         |
| Command inspection            | Configuration-independent [command requirements and recorded receipts](commands.md#command-capabilities-and-recorded-receipts); runtime state remains unknown.                               |
| Verified starting copies      | Immutable generations, checksums, history checks, inspection and refresh; see [Baselines](baselines.md)                                                                                      |
| Privacy transformations       | Stable pseudonyms, replacement, exclusion, date shifting and structured-data rules; see [Sanitization](sanitization.md)                                                                      |
| Production-shaped preparation | Separately approved restricted readers, extraction and access retirement; see [source boundaries](production-source.md)                                                                      |
| Representative datasets       | Smaller datasets preserving relationships, with optional shape and coverage evidence; see [dataset configuration](configuration.md)                                                          |
| Supabase files and identities | Approved [Storage capture](baselines.md#storage-and-privacy), local provider sign-in and reviewed copied-account association; see [authentication](configuration.md#supabase-authentication) |

### Core · rehearse the change and the application

| Capability                  | What is included                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration workflows         | Exact SQL histories, native Prisma 7/8, Drizzle, Knex and TypeORM PostgreSQL profiles, and dbmate, golang-migrate, Flyway, Cloudflare D1 and SQLite Drizzle and Prisma files; see [toolchains](#supported-environments-and-toolchains)                                                                                                |
| File-based rehearsals       | Owned SQLite snapshots, sanitized baselines and reviewed plain SQL, dbmate, Flyway, D1, Drizzle and Prisma migrations [without Docker](sqlite.md)                                                                                                                                                                                     |
| Database behavior           | Schema, rows, relationships, sequences, declared prerequisites, triggers and [security expectations](runtime-policies.md)                                                                                                                                                                                                             |
| First sample rehearsal      | [`rehearsal try`](commands.md#try-a-sample-rehearsal) runs a complete rehearsal on bundled synthetic SQLite data                                                                                                                                                                                                                      |
| Full rehearsal              | Restore the baseline, apply approved candidates, verify and run the application proof; try the [tutorial](tutorial.md)                                                                                                                                                                                                                |
| Run results                 | One-line `run`, `verify` and `reset` results that name a failed SQL migration on PostgreSQL, Supabase, MySQL or MariaDB, shown again by [`rehearsal result`](commands.md#run-results)                                                                                                                                                 |
| Pull request rehearsals     | A [GitHub Action](ci.md) rehearses a pull request's pending SQL, Prisma 7, Drizzle and Knex migrations on a GitHub-hosted runner from committed synthetic records                                                                                                                                                                     |
| Existing sandbox migrations | Apply approved candidates without resetting local edits; see [CLI commands](commands.md)                                                                                                                                                                                                                                              |
| Application proofs          | Project tests, HTTP assertions, readiness and hands-on sessions; see [Standalone workflow](standalone-workflow.md)                                                                                                                                                                                                                    |
| Dependent databases         | Declared dependencies, ordered startup/migration and reverse-order stopping; see [configuration](configuration.md)                                                                                                                                                                                                                    |
| Migration review            | Optional static warnings and supported read-only sandbox [impact measurements](commands.md#static-migration-insights)                                                                                                                                                                                                                 |
| Local sign-in               | On Supabase: declared [test accounts](runtime-policies.md#test-accounts), [sign-in as a copied account](commands.md#sign-in-as-a-copied-account) without a provider, and a [drafted identity policy](commands.md#draft-the-identity-policy)                                                                                           |
| Questions for Claude        | Optional [`result explain`](commands.md#explaining-a-failed-migration), [`doctor explain`](commands.md#explaining-doctor-findings), [`candidates review`](commands.md#production-risk-review-with-claude) and [`candidates proofs`](commands.md#draft-proof-checks-with-claude) send a previewed text with your own Anthropic API key |

Warnings and measurements help review; they do not guarantee correctness. Your proof
command determines which application behavior is exercised.

### Core · control local resources and recovery

| Capability                   | What is included                                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime choice and retention | PostgreSQL/Supabase profiles, the MySQL and MariaDB targets, engine discovery, start/stop, verify, reset, discard and lifecycle policies; see [Runtime lifecycle](runtime-lifecycle.md) |
| Resource review              | Owned environment, container, volume and image inventory with available [CPU, memory and disk measurements](runtime-lifecycle.md#reading-resource-measurements)                         |
| Reviewed cleanup             | Baseline generations, selected runtime data and eligible unused images with protection settings; see [Local Resources](runtime-lifecycle.md#local-resources-manager)                    |
| Qualified VM controls        | Colima startup, owned-idle stopping and explicit shared-VM [shutdown review](runtime-lifecycle.md#shut-down-the-vm-explicitly)                                                          |
| Concurrent work              | Cooperative leases, optional measured-capacity admission and reviewed dead-holder recovery; see [capacity settings](configuration.md#measured-capacity-admission)                       |
| Restore preparation          | Optional verified COPY-encoding cache and [baseline-size inspection](configuration.md#verified-copy-encoding-reuse-and-baseline-sizing)                                                 |
| Recovery and automation      | Cancellation, retained failure state, redacted support reports, versioned JSON, exit codes and [ESM/TypeScript APIs](typescript.md); see [commands](commands.md)                        |
| Release checks               | Interactive CLI notices, opt-in guide checks and official update links; see [Updates](updating.md)                                                                                      |

### VS Code Starter · the visual workbench

Starter uses the project's Core package for execution and safety decisions.

| Capability              | What is included                                                                                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project guidance        | Dashboard, sidebar, setup help, waiting counts that follow migration file changes and qualified PostgreSQL/Supabase inspection when the engine is unavailable, using a compatible Core package. |
| Migration review        | Search, filters, waiting-first ordering, dependencies, remembered selections and approval digests; separate Prisma 8 graph/hash and Knex review                                                 |
| Sandbox work            | Rehearsals, reset and rehearse again in one step, migration without reset, verification, local app links and lifecycle actions                                                                  |
| Editor rehearsals       | Rehearse This Migration from the editor or Explorer, with the last result for the open migration in the status bar                                                                              |
| Baseline evidence       | Integrity, counts, privacy/Storage summaries, optional shape comparisons and redacted report export                                                                                             |
| Recovery                | Failure explanations that name the failed migration, supported input navigation, progress, cancellation and local activity                                                                      |
| Resources               | Search/filter/sort, paged inventory, protection settings, cleanup previews and qualified VM shutdown                                                                                            |
| Configuration           | Validated forms, exact diffs, concurrent-edit protection, display profiles and local authentication review                                                                                      |
| Updates and preferences | Version notices and release/update links, reviewed commands, independent consent and recovery guidance                                                                                          |
| SQLite                  | Target-aware readiness, file enable/pause controls and exact Core file operations                                                                                                               |

[Install Starter](vscode.md); use the
[extension guide](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md)
for its pages, controls and settings. Workspace Trust gates process execution, passive
inspection is read-only, updates never force a reload and Starter has no telemetry.

## Supported environments and toolchains

| Area                                                                         | Walkthrough and exact limits                                                                                                                                               |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node and local platforms                                                     | Node 22/24/26; macOS/Linux and the WSL 2 preview. See [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md) for exact hosts and versions |
| PostgreSQL                                                                   | [PostgreSQL walkthrough](postgresql.md) · [configuration](configuration.md#database-runtime)                                                                               |
| Supabase                                                                     | [Supabase walkthrough](supabase.md) · [authentication](configuration.md#supabase-authentication)                                                                           |
| SQLite                                                                       | [SQLite requirements and scope](sqlite.md): separate native binding, file and memory-supervision limits                                                                    |
| MySQL · 8.4 LTS, plain SQL, Prisma Migrate, Drizzle Kit, Knex and TypeORM    | [MySQL walkthrough](mysql.md) · [configuration](configuration.md#mysql) · [what isn't supported yet](mysql.md#not-supported-yet)                                           |
| MariaDB · 11.8 LTS, plain SQL, Prisma Migrate, Drizzle Kit, Knex and TypeORM | [MariaDB section](mysql.md#mariadb) · [configuration](configuration.md#mariadb) · [what isn't supported yet](mysql.md#not-supported-yet)                                   |
| Prisma Migrate 7.10.1                                                        | [Prisma 7 walkthrough](prisma-7.md) · [configuration](configuration.md#native-prisma-migrations)                                                                           |
| Prisma 8 RC · 8.0.0-rc.25                                                    | [Prisma 8 walkthrough](prisma-8.md) · [compiled graphs and qualified host scope](configuration.md#native-prisma-8-migrations)                                              |
| Drizzle PostgreSQL                                                           | [Drizzle walkthrough](drizzle.md) · [versions and constraints](configuration.md#native-drizzle-migrations)                                                                 |
| Prisma Migrate SQLite · 7.10.1                                               | [SQLite projects](prisma-7.md#sqlite-projects) · [folders, foreign keys and history table](configuration.md#prisma-migrate-with-sqlite)                                    |
| Drizzle SQLite · drizzle-orm 0.45.4                                          | [SQLite projects](drizzle.md#sqlite-projects) · [journal, sections and history table](configuration.md#drizzle-with-sqlite)                                                |
| Knex PostgreSQL · 3.3.0                                                      | [Knex walkthrough](knex.md) · [isolated worker, exact pins and limits](configuration.md#native-knex-migrations)                                                            |
| Knex MySQL and MariaDB · 3.3.0 with mysql2 3.25.0                            | [Knex migrations](mysql.md#knex-migrations) · [fixed settings and limits](configuration.md#knex-on-mysql-and-mariadb)                                                      |
| TypeORM PostgreSQL · 1.1.4 and 0.3.31                                        | [TypeORM walkthrough](typeorm.md) · [compiled JavaScript, exact pins and limits](configuration.md#native-typeorm-migrations)                                               |
| TypeORM MySQL and MariaDB · 1.1.4 and 0.3.31 with mysql2 3.25.0              | [TypeORM migrations](mysql.md#typeorm-migrations) · [fixed settings and limits](configuration.md#typeorm-on-mysql-and-mariadb)                                             |
| dbmate PostgreSQL and SQLite · 2.39.0                                        | [dbmate walkthrough](dbmate.md) · [file rules, transactions and history table](configuration.md#dbmate-migrations) · [SQLite](configuration.md#dbmate-with-sqlite)         |
| golang-migrate PostgreSQL · 4.20.1                                           | [golang-migrate walkthrough](golang-migrate.md) · [file rules and history row](configuration.md#golang-migrate-migrations)                                                 |
| Flyway PostgreSQL and SQLite · 13.15.0                                       | [Flyway walkthrough](flyway.md) · [file rules, transactions and history table](configuration.md#flyway-migrations) · [SQLite](configuration.md#flyway-with-sqlite)         |
| Cloudflare D1 SQLite · wrangler 4.177.0                                      | [D1 walkthrough](d1.md) · [file rules and history table](configuration.md#cloudflare-d1-migrations)                                                                        |
| Package managers                                                             | npm, pnpm, Bun and Yarn, except Yarn Plug'n'Play: [package managers](configuration.md#package-managers)                                                                    |
| Desktop editor and VM controls                                               | [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md) and [Runtime lifecycle](runtime-lifecycle.md)                                      |

General platform support does not qualify every native SDK or binding. Use an older
release's bundled documentation when its behavior differs.

## Where Rehearsal is heading

See the [roadmap](roadmap.md) for the next priority, queued work and longer-term plans.
