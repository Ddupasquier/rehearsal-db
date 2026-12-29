# Rehearsal compatibility policy

Documented public contracts are backward compatible within each stable major release
line, including **2.x**. Minor releases may add compatible capabilities; patch releases
fix defects. Intentional breaking changes require a new major version, changelog entry
and migration path. Historical 0.x releases allowed breaking changes in minor versions;
their patches remain compatible within each minor line. Existing artifacts and granted
license rights are unchanged.

## Public contracts

- Configuration names, types, defaults, validation and schema versions.
- Baseline formats and checksum meaning.
- Ordered migration digests and classifications.
- CLI commands, flags, state changes and exit codes.
- Versioned JSON result and error envelopes.
- Verification gates and their ordering.

Rehearsal must never silently reinterpret an old config, baseline, digest or successful
receipt. Consumers must negotiate optional capabilities and refuse unknown required
variants. See [the stability policy](docs/stability.md) for version and upgrade guidance
and [released capabilities](docs/capabilities.md) for current channel availability.

## Node.js and installation

Core supports **Node.js 22, 24 and 26**; **Node.js 24 LTS** is the recommended default
and release-build runtime. End-of-life and unverified future lines are unsupported.
Removing a line after upstream end-of-life requires a changelog entry. Individual
migration tools may require a narrower range. SQLite projects and the `try` demo
require a [supported Node.js 24 or 26 build](docs/sqlite.md#requirements) with
compatible SQLite, plus `lsof` and `ps`. Node.js 22 lacks the SQLite authorizer API.

The [OS helpers](installers/README.md) accept these same Node lines. They never install
Node or switch a project's runtime automatically. Use the project's version manager or
the helper's explicit executable path when a desktop launcher cannot find Node.

Since Core 2.9.0, installation no longer runs a setup script. After installation,
run `npx @rehearsal-db/core` in the application folder and choose **Set the stage**
to review and create your settings. In a monorepo, do this in each app that uses
Rehearsal. See [Getting started](docs/getting-started.md#2-install-rehearsal).

## Operating systems and execution location

The execution environment is where Node, Docker and Rehearsal run. A Windows desktop
connected to a Linux extension host is not native Windows execution.

| Execution environment                                                    | Runtime boundary                                                                                             |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| macOS, Intel or Apple Silicon                                            | Use a supported Node build. PostgreSQL and Supabase require a local Docker-compatible engine.                |
| Linux                                                                    | POSIX runtime; Ubuntu 24.04 is the primary PostgreSQL/Supabase fixture environment.                          |
| Windows with WSL 2                                                       | Preview. Use Linux Node and the Linux filesystem. PostgreSQL and Supabase also need a Linux Docker engine.   |
| Native Windows Node, PowerShell or Command Prompt                        | Version, help and read-only project discovery only; runtime/setup/database actions refuse with WSL guidance. |
| WSL 1 or a WSL project on `/mnt/c` or another Windows-mounted filesystem | Unsupported for database runtime work.                                                                       |
| SSH, Dev Containers, Codespaces or browser-only VS Code                  | No end-to-end support claim.                                                                                 |
| iOS, iPadOS, Android, BSD and other unlisted systems                     | Unsupported.                                                                                                 |

Keep WSL keys, baselines and working files on its Linux filesystem. Rehearsal does not
move projects automatically. Do not bypass native Windows refusal with permission bits
or a shell wrapper; Linux tests do not qualify Windows ACLs, process retirement or
baseline filesystem semantics. See [Windows and WSL setup](docs/getting-started.md#windows-use-a-wsl-2-linux-workspace).

### What platform verification proves

The platform workflow installs the packed package on actual Linux, macOS and Windows
runners, including paths with spaces and Unicode. Windows checks the intentional runtime
refusal; passing that job does not prove a native Windows database works.

The WSL job uses a disposable Ubuntu 24.04 distribution and local Unix-socket Docker
Engine, without Docker Desktop or a TCP daemon. It verifies Linux execution and filesystem
location, then runs PostgreSQL/dependent-target fixtures. Node release checksums and
Docker's signed apt repository protect installation integrity; they are not independent
publisher authentication.

Actual reports identify the artifact, OS, CPU and exercised boundary. WSL evidence does
not qualify Supabase/Auth/Storage, a real VS Code session connected to WSL, every distribution,
architecture or assistive technology. Editor controller tests and real Extension Host or
browser observations are separate evidence. A configured workflow alone proves no pass.

## Database and migration profiles

| Profile                                                         | Required release and qualified scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timestamped SQL on PostgreSQL                                   | A dedicated local `postgres` Docker image; PostgreSQL **17** (`postgres:17-alpine`) is the qualified version. Hosted URLs and unmanaged servers are refused.                                                                                                                                                                                                                                                                                                                                               |
| Supabase                                                        | The owned local service stack, verified with Supabase CLI **2.117.0**; Auth and Storage behavior apply only to this target.                                                                                                                                                                                                                                                                                                                                                                                |
| Prisma Migrate **7.10.1**                                       | Core **2.1+**, Starter **0.1.26+** with native-history support; format **3**. Qualified on PostgreSQL 17 / Ubuntu 24.04 x64 / Node 24.                                                                                                                                                                                                                                                                                                                                                                     |
| Prisma ORM **8.0.0-rc.25**                                      | Core **2.4.0+**, Starter **0.1.31+**; distinct `prisma8Migrations: 1` and format **7**. Qualified on PostgreSQL 17 / Ubuntu 24.04 x64 / Node 24, with VS Code 1.143.0 for installed Starter review.                                                                                                                                                                                                                                                                                                        |
| Drizzle                                                         | Core **2.2+**, Starter **0.1.27+** with format **4** support. Kit **0.31.11**, ORM **0.45.4**, pg **8.23.1**; PostgreSQL 17 / Ubuntu 24.04 x64 / Node 24.                                                                                                                                                                                                                                                                                                                                                  |
| Knex **3.3.0** with pg **8.23.1**                               | Core **2.10.0+**, Starter **1.3.0+**; distinct `knexMigrations: 1` and format **5** on PostgreSQL. Qualified on PostgreSQL 17 / Ubuntu 24.04 x64, with VS Code 1.143.0 for installed Starter review.                                                                                                                                                                                                                                                                                                       |
| TypeORM **1.1.4** and **0.3.31** with pg **8.23.1**             | Core **2.18.0+**; distinct `typeormMigrations: 1` and format **8** on PostgreSQL. Rehearsal runs the compiled JavaScript migrations with TypeORM's own `runMigrations()` in the Knex worker. Qualified on PostgreSQL 17 / Ubuntu 24.04 x64.                                                                                                                                                                                                                                                                |
| SQLite                                                          | Core **2.3.0+**, Starter **0.1.29+**; format **6**, status schema **2**, `sqliteTarget: 1` and `databaseCapabilities: 1`. Qualified on macOS arm64 / Node 24.21.0 / SQLite 3.53.4. SQLite 3.54.1 (Node 24.22.3+, VS Code 1.149) needs Core 2.7.0+ and Starter 1.1.1+.                                                                                                                                                                                                                                      |
| MySQL **8.4** LTS, plain SQL                                    | Core **2.20.0+**; format **9** and `mysqlTarget: 1`. Runs the official `mysql:8.4` image pinned by digest `sha256:40cbe63f…`, which Rehearsal never pulls. Checked on macOS arm64 / Node 24.21.0 / Docker 29.5.2 in Colima. Migration tools on MySQL have their own rows below. Starter's MySQL views aren't qualified.                                                                                                                                                                                    |
| MariaDB **11.8** LTS, plain SQL                                 | Core **2.20.0+**; format **9** with engine `mariadb`, and `mariadbTarget: 1`. Runs the official `mariadb:11.8` image pinned by digest `sha256:2b25eed0…`, which Rehearsal never pulls. Checked on macOS arm64 / Node 24.21.0 / Docker 29.5.2 in Colima. Migration tools on MariaDB have their own rows below. Starter's MariaDB views aren't qualified.                                                                                                                                                    |
| dbmate **2.39.0** files                                         | Core **2.17.0+**; `migrationFormat` kind `dbmate`, PostgreSQL and SQLite. Rehearsal applies the up blocks and writes dbmate's `schema_migrations` rows; dbmate never runs. Checked with the real tool on PostgreSQL 17 and SQLite 3.53.4 / Ubuntu 24.04 x64.                                                                                                                                                                                                                                               |
| golang-migrate **4.20.1** files                                 | Core **2.17.0+**; kind `golang-migrate`, PostgreSQL only. Rehearsal applies the `.up.sql` files and keeps golang-migrate's `schema_migrations` row; golang-migrate never runs. Checked with the real tool on PostgreSQL 17 / Ubuntu 24.04 x64.                                                                                                                                                                                                                                                             |
| Flyway **13.15.0** files                                        | Core **2.17.0+**; kind `flyway`, PostgreSQL and SQLite. Rehearsal applies versioned `V` files and writes `flyway_schema_history` rows; Flyway and Java never run. Checked with the real tool on PostgreSQL 17 and SQLite 3.53.4 / Ubuntu 24.04 x64.                                                                                                                                                                                                                                                        |
| Cloudflare D1 files (wrangler **4.177.0**)                      | Core **2.19.0+**; kind `d1`, SQLite only. Rehearsal applies the numbered files and writes wrangler's `d1_migrations` rows; wrangler never runs and Cloudflare is never contacted. Checked with the real tool on SQLite 3.53.4 / macOS arm64 / Node 24.21.0.                                                                                                                                                                                                                                                |
| Drizzle Kit files on SQLite (drizzle-orm **0.45.4**)            | Core **2.19.0+**; kind `drizzle` in the `sqlite` block. Rehearsal applies the journal's files and writes `__drizzle_migrations` rows; Drizzle never runs. Checked with drizzle-orm's libsql migrator (@libsql/client **0.18.0**) on SQLite 3.53.4 / macOS arm64 / Node 24.21.0. From Core **2.21.0**, `driver: "better-sqlite3"` keeps foreign keys on while the files run, compared with drizzle-orm's better-sqlite3 migrator on better-sqlite3 **13.2.0** (its own SQLite 3.54.1) on the same computer. |
| Prisma Migrate **7.10.1** files on SQLite                       | Core **2.19.0+**; kind `prisma` in the `sqlite` block. Rehearsal applies each folder's `migration.sql` and writes finished `_prisma_migrations` rows; Prisma never runs. Checked with the real tool on SQLite 3.53.4 / macOS arm64 / Node 24.21.0.                                                                                                                                                                                                                                                         |
| Prisma Migrate **7.10.1** files on MySQL and MariaDB            | Core **2.21.0+**; kind `prisma` in the `mysql` or `mariadb` block, format **9**. Rehearsal applies each folder's `migration.sql` and writes finished `_prisma_migrations` rows; Prisma never runs. Checked with the real tool on MySQL 8.4 and MariaDB 11.8 / macOS arm64 / Node 24.21.0.                                                                                                                                                                                                                  |
| Drizzle Kit files on MySQL and MariaDB (drizzle-orm **0.45.4**) | Core **2.21.0+**; kind `drizzle` in the `mysql` or `mariadb` block, format **9**. Rehearsal sends the journal's files one section at a time and writes `__drizzle_migrations` rows; Drizzle never runs. Checked with drizzle-orm's mysql2 migrator (mysql2 **3.25.0**) on MySQL 8.4 and MariaDB 11.8 / macOS arm64 / Node 24.21.0.                                                                                                                                                                         |
| Knex **3.3.0** with mysql2 **3.25.0**                           | Core **2.21.0+**; format **10**, MySQL 8.4 and MariaDB 11.8. Knex's own `migrate.latest()` runs the `.cjs` migrations in the Knex worker, signed in as an account that holds rights on the sandbox's one database only. Checked on macOS arm64 / Node 24.21.0 / Docker 29.5.2 in Colima. `setup` doesn't write these settings yet.                                                                                                                                                                         |
| TypeORM **1.1.4** and **0.3.31** with mysql2 **3.25.0**         | Core **2.21.0+**; format **11**, MySQL 8.4 and MariaDB 11.8. TypeORM's own `runMigrations()` runs the compiled JavaScript migrations in the same worker and account. Checked on macOS arm64 / Node 24.21.0 / Docker 29.5.2 in Colima; failed migrations were checked with 1.1.4 only. `setup` doesn't write these settings yet.                                                                                                                                                                            |

Prisma 7 remains supported alongside Prisma 8; existing projects need no adapter or
history conversion. Prisma 8 uses compiled graph/hash identities rather than Prisma 7's
timestamp history. Its exact RC packages, Node minimums and linear-graph limits are in
[Prisma 8 configuration](docs/configuration.md#native-prisma-8-migrations). macOS,
native Windows and WSL 2 Prisma 8 execution remain unqualified. General Core platform
coverage does not qualify an SDK on another host.

The retained Prisma 7.10.1 profile uses a reviewed scoped override from its upstream
`@prisma/config@7.10.1` dependency's vulnerable `effect@3.20.0` to patched **3.22.1**.
Follow the [application-owned SDK maintenance steps](docs/configuration.md#native-prisma-migrations);
Rehearsal does not edit that dependency tree automatically. Client generation, hosted
preparation, other providers and physical-schema-drift detection are outside this profile.

The [Drizzle configuration](docs/configuration.md#native-drizzle-migrations) owns native
journal/ledger identity, fully-applied baseline requirements, dependency/layout limits
and excluded clients. Formats 1/2/3 are not converted. The [SQLite guide](docs/sqlite.md)
owns file lifecycle, privacy, recovery and binding requirements; its sampled RSS
supervision is not a hard native-memory ceiling. SQLite does not inherit the container
platform matrix.

The [Knex configuration](docs/configuration.md#native-knex-migrations) owns the exact
package pins, flat `.cjs` filename order, the default ledger and excluded features.
Knex keeps no checksums of applied files, so a format 5 baseline locks the reviewed
migration code and cannot prove which bytes originally ran. Migrations run only in a
fixed Node 24.21.0 Linux Docker worker with no network, read-only files and a
restricted database role. It needs POSIX mount paths (macOS, Linux or WSL); native
Windows refuses before reset. Older consumers refuse format 5 instead of treating
JavaScript as SQL.

The [TypeORM configuration](docs/configuration.md#native-typeorm-migrations) owns the
exact package pins, the compiled-file rules and the imports a migration may use. TypeORM
runs in the same worker as Knex, with the same isolation and POSIX mount requirement, and
reads no data source file, `ormconfig`, entities or `.env`. TypeScript migrations are not
run; build them first. Core 2.17.0 and older refuse format 8 baselines.

The [dbmate](docs/dbmate.md), [golang-migrate](docs/golang-migrate.md) and
[Flyway](docs/flyway.md) walkthroughs and their
[configuration sections](docs/configuration.md#dbmate-migrations) own the file rules,
transactions, history tables and refused files. No tool binary or package is pinned or
run, so `migrationFormat` and `migrationTool` can't be combined. Core 2.16.0 and older
refuse `migrationFormat` as an unknown configuration property.

The [Cloudflare D1](docs/d1.md) walkthrough and the
[Drizzle](docs/configuration.md#drizzle-with-sqlite) and
[Prisma Migrate](docs/configuration.md#prisma-migrate-with-sqlite) SQLite sections own
the file rules, history rows and refused files. A local libSQL or Turso file is a SQLite
file; a remote `libsql://` database is never read. Core 2.18.0 and older refuse these
SQLite `migrationFormat` kinds. With `driver: "better-sqlite3"`, a rebuild of a table
other rows refer to was compared with the driver for `ON DELETE no action`, `cascade`
and `set null` and for a deferred foreign key; `restrict` and `set default` follow
SQLite's own foreign key rules and were not run through the driver. Core 2.20.0 and
older refuse `driver` as an unknown configuration property.

The [MySQL walkthrough](docs/mysql.md) and its [MariaDB](docs/mysql.md#mariadb) section
own the server settings, the restore and type rules and the recovery after a failed file.
Both engines commit DDL as it runs, so a failed file leaves the sandbox refused until
`reset`. Core 2.19.0 and older refuse the `mysql` and `mariadb` targets and format 9
baselines.

On MySQL and MariaDB, the walkthrough's
[Prisma and Drizzle](docs/mysql.md#prisma-and-drizzle-migrations),
[Knex](docs/mysql.md#knex-migrations) and [TypeORM](docs/mysql.md#typeorm-migrations)
sections own the file rules, history rows, package pins and the restricted migration
account. The Prisma and Drizzle files that were checked follow each tool's layout but
were not generated by `prisma migrate dev` or `drizzle-kit generate`, and drizzle-kit
itself was not run. Knex and TypeORM use the worker described above, with the same
isolation and POSIX mount requirement. MySQL and MariaDB don't roll a failed migration
back, so the sandbox stays refused until `reset`. Core 2.20.0 and older refuse
`migrationFormat` and `migrationTool` in a `mysql` or `mariadb` block as unknown
configuration properties, and refuse format 10 and 11 baselines.

Flat dependent PostgreSQL/Supabase targets require their own complete config, immutable
baseline, project ID, ports, environment file and artifact directory. Nested graphs and
shared runtime ownership are unsupported. Separately reviewed source preparation may use
a temporary restricted reader; that never makes a hosted database a runtime target.

## Optional contract extensions

| Capability                           | Compatibility requirements                                                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `migrationInsights: 1` (Core 1.2+)   | Static SQL review preserves plan v1 and existing baseline/digest meanings. Consumers check exact plan/file bindings; absent analysis is not safety evidence.                                                                                                                   |
| `migrationImpact: 1` (Core 1.2+)     | Explicit target and exact whole-plan consent; current verified sandbox aggregates only, with no migration execution, runtime repair or production prediction. PostgreSQL 17+ and supported ordinary-table semantics required; unknown/partial results use `not_ready`, exit 1. |
| `workloadQueue: 1` (Core 1.3+)       | Opt-in cooperative lifecycle admission for the same OS user, boot and process namespace. Older clients and other tools do not participate. This is not a hard memory budget.                                                                                                   |
| `containerEngineLifecycle: 1`        | Configuration-independent status and reviewed VM shutdown. Qualified shutdown: macOS Apple Silicon / Colima 0.10.3 / default VZ profile. Other backends may be observable without shutdown support.                                                                            |
| `commandCapabilities: 1` (Core 2.6+) | Configuration-independent requirements and optional recorded receipt inspection. Configured operations describe PostgreSQL/Supabase workflows; SQLite retains its separate database capability contract. This does not expand native Windows or live-runtime qualification.    |

Older strict editor consumers may reject the `measure impact` activity kind, including
retained receipts; use an explicitly compatible editor. Supabase measurement uses its
owned container's built-in `supabase_admin` socket role for bounded catalog/count work,
without role promotion, credential loading or remote connections. Its relation locks
can temporarily block sandbox writers and schema changes. Counts are decimal strings or
`null` with reasons. [Impact reference](docs/commands.md#current-sandbox-data-impact).

VM shutdown adds the `engine-stop` workload ticket; older strict clients refuse it.
It does not qualify native Windows runtime, WSL distribution shutdown or other vendors'
shutdown commands. [VM shutdown policy](docs/runtime-lifecycle.md#shut-down-the-vm-explicitly).

Executable privacy policy version 2, source-access policy version 1, runtime policy
version 1 and identity policy version 1 are strict declarations. Unknown fields fail
closed; these contracts do not authorize arbitrary transformations, SQL, provider
administration, consent decisions or every PostgreSQL extension.
