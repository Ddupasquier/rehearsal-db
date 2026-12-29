# Repository architecture

Rehearsal separates shipped product code, repository automation, tests, fixtures, and
documentation so each file has one obvious home. This guide is for contributors;
ordinary setup and runtime use start in [Getting started](getting-started.md).

The [source layout](https://github.com/Ddupasquier/rehearsal-db/blob/main/src/README.md) is the authoritative map of source folders and
their responsibilities. This guide owns the contracts between those domains.

```text
rehearsal-db/
├── src/                    TypeScript product source; folder map in src/README.md
├── scripts/
│   ├── build/             clean TypeScript compilation helpers
│   ├── install/           TypeScript install-hook source
│   ├── runtime/           TypeScript runtime-launcher source
│   └── verification/      repository-only package and fixture proofs
├── dist/                   generated ESM and declaration output; never edit directly
├── types/                  compatibility entry point for generated declarations
├── tests/
│   ├── unit/              mirrors the `src/` domains
│   ├── integration/       multi-module and terminal behavior
│   ├── contracts/         public documentation and package promises
│   └── fixtures/          disposable example projects
├── examples/               downloadable tutorial projects on the published Core
└── docs/                  user and maintainer documentation
```

## Boundaries

- `src/` must never import from tests or repository-only verification scripts.
- `dist/` is rebuilt from TypeScript before tests and packaging; never hand-edit it.
- Database-specific lifecycle behavior belongs in `src/targets/`.
- `scripts/verification/` is never included in the npm package.
- `examples/` is never included in the npm package. Each example installs one exact
  published Core version from npm, and readers download it from GitHub. Tests and
  verification scripts use `tests/fixtures/`, never an example.
- Public consumers use only the paths declared in `package.json#exports`.
- Existing public `runtime/migration_history`, `container_retirement`,
  `service_environment` and `managed_prototype` module paths remain small export
  facades. Their implementations live in the domain folders above; private imports
  use those owners directly. The public `baseline/privacy_engine` facade likewise
  keeps its path while the privacy stages live together under `baseline/privacy/`.
- Unit tests mirror their source domain. Cross-domain workflows belong in
  `tests/integration/`; durable public promises belong in `tests/contracts/`.
- `tests/helpers/public_cli.mjs` and `scenarios/process.mjs` share a closed test-failure
  projection: fixed categories, phase labels and bounded exit/signal metadata.
  Test reports must not retain raw child errors, argv, provider output or SQL.
  Unknown failures stay unclassified; later passing checks do not establish their cause.

## Command capability inspection

`project/command_capabilities.mts` owns the bounded command-requirement projection;
`project/receipt_provenance.mts` owns explicit recorded-receipt parsing and stable,
private, confined POSIX reads. The thin capability CLI handler consumes these
owners through a separate advertised version-1 contract. It does not load project
configuration, probe tools/engines, select a backend or replace live readiness.
Receipt observations never establish current input matches, time or live state.
Held ancestry and before/after file identity checks detect observed drift; they
are not atomic openat resolution or a sandbox against privileged concurrent work.

## Documentation audiences

Site navigation separates Getting started, User reference and Maintainers. Installation,
rehearsal, results and failure recovery belong in the first journey; configuration,
supported environments, troubleshooting and data safety belong in reference. Keep
deletion, production-access and unsupported-behavior warnings visible to users.

`docs/capabilities.md` owns the released Core and Starter capability catalog and their
independently verified release snapshots. READMEs provide short outcome summaries and
link to that catalog. `docs/roadmap.md` owns intended and paused directions; linked
subject guides retain their technical contracts. Review these summaries and owners
with every release. A development manifest or passing candidate check does not establish
publication or promote an intention to a released capability.

`docs/updating.md` answers release changes, compatibility, updating, breaking changes
and origin verification with links to deeper owners. Build, test and publishing details
belong in maintainer guidance, not installation prerequisites. `docs/releasing.md` owns
current publishing controls; historical incidents stay in release and issue history.

## CLI modules

The executable is split by responsibility so no command file becomes a second
application layer. Scripted commands and the interactive guide resolve through the same
typed registry and produce the same result contract:

- `rehearsal.mts` owns process lifecycle, project locking, guided-loop coordination, and
  top-level error handling. It does not implement commands. A locked command
  fingerprints the installed package (`shared/operation_guard.mts`: the path and exact
  bytes of `package.json`, `dist/src` and `dist/scripts/runtime`) when it starts and
  checks it again when it ends; runtime commands also check it just before and after the
  manager runs. The reads run concurrently, because on a slow drive with an evicted
  cache one-by-one reads wait on every file.
- `arguments.mts` owns the command-line contract and mutation classification.
- `command_contract.mts`, `command_registry.mts`, and `command_output.mts` define command
  context, handler selection, stable JSON envelopes, human rendering, and exit codes.
- `*_command_handlers.mts` and `runtime_action_handlers.mts` group handlers by project,
  source, identity, inspection, application, or runtime responsibility.
- `cli_commands.mts` composes those focused families in precedence order without
  implementing their behavior.
- `guided.mts` owns the interactive home screen and first-run questions.
- `guided_updates.mts` owns optional update consent and reminders in that guide;
  `update_advisory.mts` bounds public release metadata, private preferences and
  installation-origin checks. `updates/startup_updates.mts` presents a bounded,
  best-effort notice for ordinary human-terminal commands. Update checks never
  participate in passive JSON inspection.
- `runtime_commands.mts` coordinates local runtimes and project proofs.
- `cli/presentation/cleanup_rendering.mts` owns human cleanup previews and outcomes;
  it never performs cleanup. The existing `renderers.mts` entry retains its exports.
- `cli/presentation/failure_output.mts` owns CLI failure normalization and human/JSON
  formatting. The executable retains output-stream selection and the process exit code.
- `runtime_readiness_rendering.mts` presents shared engine choices and doctor readiness.
  `engine_discovery.mts` owns bounded host/engine observations; `local_docker_context.mts`
  owns explicit selection and local endpoint binding. Support reports reuse those
  observations without exposing private context or endpoint identities.
- `runtime_stack_runner.mts` selects configured targets, binds their reviewed engine
  and configuration identities, executes the serial stack and retains receipt-bound
  cleanup. `runtime_workload_admission.mts` applies optional lifecycle admission before
  that work; application proofs and interactive sessions are deliberately outside it.
- `workload_command_handlers.mts` exposes local queue inspection and exact dead-holder
  metadata recovery without a project lock or Docker. `runtime/resources/workload_queue.mts`
  owns cooperative lifecycle admission; its store owns bounded private atomic tickets,
  and its location helper binds the local user, boot and PID namespace independently
  of per-command temporary directories. No background scheduler is installed.
- `runtime/resources/cleanup.mts` plans and applies `cleanup`. `runtime_record.mts`
  keeps the private per-machine record of each Supabase and PostgreSQL runtime a
  project starts, in the directory `shared/user_state_directory.mts` resolves, and
  `orphaned_runtimes.mts` lists and removes recorded runtimes the configuration no
  longer names. Selection needs the same project folder, a recorded runtime ID and
  Docker's ownership labels; removal proves them again first.
- `engine_command_handlers.mts` exposes configuration-independent engine status and
  reviewed VM shutdown. `runtime/engines/engine_lifecycle.mts` owns the closed result,
  shared-workload review and coordination; `engine_colima_backend.mts` owns the
  qualified profile, disk, boot and process proofs. Explicit shutdown uses the
  shared `engine-stop` workload ticket instead of creating a project lock. Its
  signal scope preserves typed uncertainty after dispatch, and installed-package
  fingerprint checks still surround the mutation. Automatic owned-idle shutdown
  remains a separate receipt-bound policy.
- `runtime_planning.mts` owns read-only stack plans and exact candidate summaries.
  Its stack doctor appends advisory warnings from `project/artifact_source_control.mts`,
  which runs bounded, read-only `git` checks on each target's `.rehearsal` directory and
  never changes readiness.
- `runtime_results.mts` records each `run`, `verify` and `reset` outcome once the command
  passes candidate confirmation and adds its final line. `cli/results/run_result.mts` owns
  the closed summary and line; `run_result_storage.mts` owns owner-only atomic files with
  bounded retention in `.rehearsal/results/`. Operation stages and progress stay with
  activity history, which a summary references by `operationId`.
- `cli/results/proof_output.mts` saves a failed project command's or application
  start's masked output tail next to those summaries, with its own bounded retention.
  `cli/runtime/project_command.mts` writes it when a preparation command or proof fails;
  `application/session.mts` keeps the start command's output tail until readiness and
  reports a missed readiness check with its evidence.
- `try_command_handlers.mts` dispatches `rehearsal try`. `cli/try/try_sample.mts` copies
  the bundled `samples/sqlite-library` text files into a new owner-only temporary folder
  and builds its synthetic database; `try_rehearsal.mts` checks the host and SQLite
  runtime first, then runs this package's CLI in that folder for `baseline create`,
  `candidates` and `run`, with `REHEARSAL_USER_STATE_DIRECTORY` inside the folder. It
  confirms only a candidate set whose files match the bundled sample and never reads
  the current directory.
- `editor_command_handlers.mts` exposes bounded migration and configuration review
  contracts plus digest-bound, non-destructive stale-environment stop review. It also
  keeps impact preview/measurement dispatch thin; aggregate policy stays in runtime.
- `source_commands.mts` coordinates approved source access and refresh.
- `renderers.mts` formats human-readable results without changing state.
- `terminal.mts` owns prompts, colors, and terminal exit behavior.

Command handlers receive an explicit context containing parsed flags, selected config,
guided state, and session-local caches. They return a rendered, text, or silent result;
only the shared output boundary creates JSON envelopes or writes final human output.
`runtime/migrations/migration_failure.mts` owns bounded provider-envelope SQLSTATE recognition,
fixed classification/remediation and closed safe diagnostic validation. Target drivers
never forward SQL or provider error details. The manager summary reconstructs that
fixed diagnostic across the child-process boundary; CLI JSON and private operation
history expose the same projection. Activity adds a separate `recentFailures` list,
leaving existing strict progress/recent receipt shapes unchanged for old clients.
The optional `source` projection is owned by `runtime/migrations/migration_failure_source.mts`.
For individually dispatched PostgreSQL files, it identifies the attempted execution
input by its reviewed filename, exact SHA-256 and baseline/candidate kind. The driver
hashes the bytes it loads before dispatch; changed reviewed bytes refuse execution.
Only a safe project-relative candidate path may be included, never an absolute path;
baseline inputs keep that path null. This is not attribution of the failing SQL's actual
origin: included scripts, functions and triggers can fail elsewhere. SQL line and column
remain null there. `runtime/migrations/migration_failure_location.mts` separately reads
where the provider says a migration failed: the Supabase CLI's `Applying migration`
line before its single error, limited to files the run staged, with its `At statement`
index, or the `<stdin>` line psql reports because migrations run as `--file=-`.
Drivers pass that location, and only with `--debug` the provider's first error line
and the token under its caret, to the CLI as closed base64 frames after the fixed
failure header. No other provider text crosses the
boundary. `cli/runtime/manager_failure.mts` counts the file's position in the target's
confirmed list and reports it as `error.context.failedMigration` and the saved result's
`failure.migration`; progress records and `source` keep their shapes for older clients.
Ambiguous or unavailable evidence is still not inferred from candidate count.
`cli/presentation/failure_output.mts` preserves the outer category and cleanup warning when a
stack failure wraps the original migration error. It projects only a validated fixed
diagnosis from at most four original-error wrappers, never cleanup siblings or causes.
`shared/owned_process_deadline.mts` tells its caller when the deadline itself, not an
interruption, ended a command. The PostgreSQL and MySQL command runners turn that into
a budget error that is still a transport failure and reads like one, and only the code
that sends a migration file's own SQL catches it. That code prints the fixed line
`runtime/migrations/migration_time_budget.mts` owns, with the file's location frame,
and the CLI reads it back as `error.context.migrationTimeout` and classifies it as the
migration's failure. A slow history statement, a restore, a start and every other
expired budget stay transport failures.
Session caches never appear in the public parsed-flags type.
Owned child output is decoded as UTF-8 independently for stdout and stderr, preserving
characters split across pipe chunks. Byte counts and per-stream limits use the original
bytes; an incomplete trailing sequence becomes a replacement character when the process
closes. If a process floods its byte boundary, Rehearsal sends TERM and forcibly reaps
only that owned process group after one second; a child ignoring TERM cannot leave the
operation hanging indefinitely.
Application sessions retain no diagnostic text; each stream reports total observed raw
bytes, saturated at `Number.MAX_SAFE_INTEGER`.

Repository contracts keep the process entry point at 300 lines or fewer and every
handler-family module at 350 lines or fewer. A new command belongs in the narrowest
existing family, or in a new focused family when it represents a genuinely separate
responsibility.

Static Migration Insights has a separate additive contract from migration-plan v1 and
post-failure SQLSTATE diagnosis. `runtime/migrations/inspection/migration_insights_input.mts` owns bounded
regular-file reads and private exact-input text; the existing inventory, baseline-prefix
and topology owners still calculate the candidate digest. It follows only a baseline's
`.rehearsal/current` link, after checking the generation folder and manifest it names,
and gives every refusal a named rule, a project-relative path and the target. Repeated shared-directory
inputs must keep the same raw hash; findings retrieve text only by its expected hash.
`shared/held_path_ancestry.mts` retains canonical directory identities and timestamps
to refuse detected concurrent ancestry changes. Timestamps count from the project folder
down. Folders above it must stay the same folders on the same path, but unrelated entries
in them may change, so activity in a home folder is not a refusal; a folder above the
project that is swapped out and restored between two observations goes unnoticed. The
project folder is the canonical working directory unless the caller names one, and a
held folder outside it keeps timestamps from the filesystem root. This is not atomic
`openat` resolution or a filesystem sandbox; leaf checks and existing workspace trust
remain necessary.
`migration_sql_lexer.mts` and
`migration_sql_scan.mts` own bounded lexical positions and fixed review hints, not SQL
validation. `migration_insights.mts` alone projects redacted public findings and explicit
coverage/unknown states. The editor consumes that contract; it must not reimplement SQL
analysis or infer runtime measurements from static warnings.

Migration impact is a separate optional contract, not a new rehearsal gate.
`runtime/migrations/impact/migration_impact_plan.mts` recognizes only bounded simple SQL forms and retains
private relation/column specifications; it does not execute migrations or claim SQL
validity. `migration_impact_queries.mts` validates those specifications and generates
fixed, identifier-quoted aggregate queries. `migration_impact_catalog.mts` owns the
closed native index, statistics and operator-family predicates. Metadata checks refuse unsupported
table, type and operator semantics; public output contains count strings or explicit
unknowns, never those private specifications, SQL, object names or row contents.
`migration_impact.mts` binds preview and measurement reports to the whole candidate
digest, selected target, immutable baseline and exact input bytes. It rechecks the
binding after measurement and never interprets current counts as sequential migration
simulation or a production prediction.

`targets/migration_impact_runtime.mts` owns access to an already-running, verified,
ownership-proven local sandbox and its unchanged identity. It does not start/repair
an engine, reset data or apply migrations. Measurement uses one read-only repeatable
read count transaction with bounded locks, statements, output and total duration.
The environment-scrubbed client connects only through the proven owned container's
fixed local socket. PostgreSQL uses its configured local owner; Supabase uses its
built-in `supabase_admin`, not the restricted application-facing `postgres` role.
The fixed temporary-file bound and namespace-catalog lock require that local
administrator. No grants, role promotion, password access, network connection or
caller-selected SQL is added; the same read-only compiler and metadata refusals apply.
A separate read-only catalog preflight retains relation OIDs; globally ordered
`SHARE ROW EXCLUSIVE` locks precede the first repeatable-read snapshot, preventing
index/statistics DDL from outrunning its metadata checks. Counts recheck the retained
OIDs and supported semantics after locking. A concurrent name-to-view swap can
transiently lock view dependencies within the selected sandbox, but cannot make the
compiler execute that view query or return its counts. This is not atomic name/OID
resolution or a sandbox for a compromised database server. The private transport
also takes a bounded database-local namespace-catalog `SHARE` lock before relation
name resolution, preventing schema rename/swap during checks and aggregates.
This can temporarily block schema-catalog changes anywhere in that selected
disposable database; it does not change another database or acquire a cluster-wide lock.
The transport invokes the script compiler after final identity preflight so a slow check cannot
leave an earlier, larger server deadline embedded in the submitted script. The CLI
classifies `measure impact` for the existing project-operation lock and cancellation
owner despite the SQL being read-only; operation metadata/history may be written.
`inspect impact` is an offline preview. Both require one explicit configured target;
measurement additionally requires the exact whole-plan confirmation. Neither command
is a prerequisite for ordinary `run` or `migrate`, and both remain free CLI features.

## Configuration pipeline

The stable `project/configuration.mts` facade keeps existing imports compatible while
configuration work moves through explicit phases under `project/configuration/`:

1. `configuration_discovery.mts` selects one supported project-owned config path.
2. `configuration_schema.mts` validates the raw object shape and rejects unknown keys.
3. `configuration_normalization.mts` applies defaults and semantic safety constraints.
4. `configuration_resolution.mts` resolves owned paths from the project root and checks
   destructive-operation boundaries.

The `project_discovery.mts` facade orchestrates the separate read-only Project Profile.
Its versioned contract, bounded metadata access, and application inference live in
focused modules under `project/discovery/`. They never import project modules and classify
output as detected, suggested, or requiring a human decision. Discovery may report
proposed configuration fields, but setup and configuration rendering remain the only
owners that can prepare writes. Editor clients consume `rehearsal discover --json`;
they do not reproduce comprehensive discovery rules.

`project_discovery_migration_tool.mts` owns migration-format classification and
directory-selection decisions, including the existing Prisma 7 and Drizzle paths
and separate Prisma 8 metadata. The project-profile facade delegates those choices.

The public contract/defaults, primitive validators, project detection, and starter
rendering have their own focused modules. `NormalizedRehearsalConfig` is inferred from
the normalizer, while the package's public declarations are emitted from the same
TypeScript implementation. Repository contracts keep the facade at 50 lines or fewer
and each configuration phase at 700 lines or fewer.

## Installed-consumer verification

Repository verification installs the package tarball into disposable projects; it must
not import unpublished product source by accident. One scenario catalog drives both the
individual fixture commands and `npm run release:verify`.

- `scenarios/artifact.mjs` selects or packs one tarball, reads its package identity, and
  records its SHA-256 before installation.
- `scenarios/workspace.mjs` creates and removes only scenario-owned scratch roots.
- `scenarios/process.mjs` starts commands with inherited credentials removed unless a
  scenario explicitly supplies a safe value.
- `scenarios/application_session.mjs` owns persistent application and terminal-session
  checks.
- `scenarios/fixture_container.mjs` owns only the standalone source fixture: a unique
  creation ID and nonce, pinned local engine, and image-created anonymous volumes.
  Cleanup refuses ownership or mount drift, verifies removal, and cannot hide the
  original failure or report success early. This is not persistent-runtime cleanup.
- `scenarios/catalog.mjs` is the sole ordered list of installed-consumer scenarios.
- Fixture files contain only the target setup and assertions unique to that scenario.

Each scenario remains independently runnable through its `test:fixture:*` script. The
complete release gate runs every catalog entry against the same immutable tarball and
writes its version, SHA-256, tool environment, commands, timings, and results under
`test-results/release-gate/`.
The existing Supabase scenario includes native syntax and populated-row constraint
failures, fixed public error/history diagnostics, reviewed corrections and independent
data/Storage preservation checks. It does not infer a rollback from a failed migration.

## Runtime lifecycle

Every path that creates or writes into a target's `.rehearsal` directory calls
`shared/artifact_directory.mts` first. It creates the owner-only directory, refuses a
symbolic link in its place, and writes a self-ignoring `.gitignore` with an exclusive,
no-follow create; an existing regular `.gitignore` is never modified. Integrity checks
inside the directory keep their own exact allow-lists below it, so this file needs no
exceptions there.

The separate `runtime/migrations/native/prisma8/prisma8_artifacts.mts` owner provides
bounded, pure compiled-JSON integrity review through the advanced migrations export.
It validates the pinned Prisma 8 migration hash, shallow operation structure and
invariant consistency, returning only redacted counts and history hashes. It does
not execute operations, validate contract snapshots or replace the Prisma 7 adapter
and baseline format. Project discovery identifies conventional metadata separately
from this artifact review; neither establishes Prisma 8 runtime qualification.

Core 2.4.0's separate executable Prisma 8 path uses `prisma8_inventory.mts` for
compiled-file and graph receipts, `prisma8_toolchain.mts` for the exact installed
SDK closure, and `targets/native/prisma8_migration_process.mts` for replay through
the shared owned-process boundary. Format 7 retains semantic edge identities and
exact snapshot/file receipts independently of Prisma 7's format 3. Core-owned
Prisma 8 children preserve explicitly enabled Electron Node mode without inheriting
ambient Node overrides. The worker loads the pinned SDK and compiled JSON, never
project `prisma.config.ts` or author migration TypeScript. The
[configuration profile](configuration.md#native-prisma-8-migrations) owns the exact
rc.25/linear-graph limits and independently qualified native host scope.

Prisma 8 retains at most one process-local toolchain evidence record. Reuse
requires fresh dependency resolution and checks of every original file and
directory identity; drift refuses the call rather than silently replacing the
reviewed digest. No persistent cache or held file handles survive the operation.
Cancellation is cooperative between bounded filesystem operations; it does not
claim to interrupt an operating-system filesystem call atomically.

Explicit Prisma Migrate 7 configuration selects `runtime/migrations/native/prisma/prisma_history.mts` for
bounded raw-byte history and native-ledger validation. The toolchain owner binds
the installed execution dependencies; `native_migration_contract.mts` distinguishes
portable baseline history from the current execution binding. Read-only active
baseline/resume checks validate fresh native inventory against the portable baseline
prefix and lock without hashing executable dependencies or creating a candidate digest.
Candidate review still binds the full current toolchain. A single plan inspection reuses
its exact per-target inventory, and deploy hashes the complete toolchain, then rechecks fresh source/private-copy
and generated-config bytes immediately before dispatch, and hashes again after execution;
no persistent hash cache or reduced dependency closure is used. Late native dispatch
and completion assert the active pointer and an unchanged regular manifest (at most
8 MiB) against the already fully verified baseline; this metadata assertion does not
rehash or newly verify row payloads and is not applied to SQL formats 1/2. Prepared
native schema/config bytes are checked again after execution. Same-owner mutation
races are not an atomic-openat or filesystem-sandbox guarantee. Baseline format 3
preserves native paths and lock bytes; existing SQL formats remain unchanged.
`targets/postgresql/postgresql_migrations.mts` owns SQL/native dispatch and exclusive private
failure-receipt creation; the driver retains stopped-container cleanup in `finally`.
`prisma_migration_process.mts` owns only private-config, bounded native execution
against the exact target proven by `prisma_target_binding.mts`. A native migration
failure preserves its data volume and requires explicit recovery; the extension
consumes the public review contract and never runs a second migration engine.

`targets/sqlite/sqlite_inspection.mts` owns the current engine-scoped capability
report. Engine identity, execution backend, observed availability and supported
features remain separate: an available backend does not prove feature support or
a successful rehearsal, and missing observations stay unknown. The
[SQLite guide](sqlite.md) owns its binding and file-lifecycle limits; the
[command reference](commands.md) owns `database capabilities --json` usage.

`runtime/lifecycle/lifecycle_engine.mts` owns the target-neutral lifecycle contract. Both
PostgreSQL and Supabase use it to dispatch commands, verify active baseline inputs,
calculate and confirm the exact migration set, write target-bound receipts, validate
runtime markers, and attempt owned failure cleanup without hiding the original error.
That cleanup can remove the disposable runtime; a failure message does not establish a
SQL transaction rollback, restoration of sandbox edits, or successful resource removal.

The files in `src/targets/` remain drivers. They prove ownership before deleting local
resources and implement only the behavior that genuinely differs: Docker PostgreSQL
containers and SQL setup on one side; Supabase CLI, Auth, Storage, and generated config
on the other. An ordinary `stop` never enters rollback or discard, so later `start`
preserves the sandbox database and Storage contents.

### SQLite boundary in Core 2.3.0

[SQLite in Core 2.3.0](sqlite.md) uses the same lifecycle dispatch without
Docker admission. `targets/sqlite/sqlite_manager.mts` owns private runtime receipts
and exact file transitions; `sqlite_files.mts` owns canonical identity guards.
`sqlite_open_handles.mts` names the fixed `lsof` the manager runs, which `doctor`
and `try` probe. `baseline/producers/sqlite_baseline.mts` creates separate format-6
generations.
`sqlite_worker_process.mts` supervises bounded private jobs, and `sqlite_worker.mts`
alone executes native SQL, typed sanitization and journal verification.

Before migration, the manager exclusively preclaims the DELETE journal and records
its identity in a dirty receipt. Only confirmed worker closure permits guarded
recovery of that original journal; a replacement or unconfirmed worker never gains
cleanup authority. Fixed transport failures preserve cleanup uncertainty through
inspection and CLI boundaries. Worker memory uses supervised sampled RSS, not a
hard native-memory or OS quota; the guide owns the exact limits. SQLite has its
own runtime qualification and does not inherit PostgreSQL/Supabase platform support.
The [capability catalog](capabilities.md) records verified release availability.

Within `targets/postgresql/`, `postgresql_resume_protocol.mts` owns retained-container
contracts, binding checks and reconstruction sequencing through an injected adapter.
`postgresql_container_resume.mts` owns private recovery receipts and real Docker
lifecycle probes, reusing those checks and retaining its existing exports. The protocol
keeps cancellation, deadlines and startup-ownership capture with reconstruction;
the adapter remains responsible for its actual engine and filesystem observations.
`postgresql_process.mts` owns finite asynchronous command/SQL budgets and the bounded
synchronous custom-adapter callback; `postgresql_resources.mts` requires successful
exact listings before recovery deletion. Built-in ledgers and native target guards
await that transport. Container retirement shares one validation/command sequence
between its existing synchronous public API and the driver's asynchronous variant.
`runtime/recovery/restore_process.mts` shares bounded COPY transport between PostgreSQL
and Supabase while each driver retains its provider-specific SQL/cache input.
The shared owned-process runner streams restore input with backpressure; interrupted
or exited-leader pipe uncertainty is bounded locally and never proves backend cleanup.

CLI command completion and database lifecycle are separate. A successful `run` can finish
and release its project lock while the configured keep-until-stop database remains
running. The project-owned CLI proof has its own primary `application-proof` stage;
HTTP readiness is optional and is not a prerequisite for a database-only proof. Public
operation receipts record those past stages, not fresh proof of subsequently changed
configuration, baseline or migration bytes. Editor presentation consumes that evidence
without interpreting database liveness as an active command or successful proof.

Repository contracts keep each target driver at 900 lines or fewer and the shared
lifecycle engine at 300 lines or fewer. A new database target must use this lifecycle
boundary rather than copying an existing driver's orchestration.

### MySQL target

The [MySQL walkthrough](mysql.md) covers use; this section is the design. The
engine is MySQL Community Server 8.4 LTS from the official `mysql:8.4` Docker
image, pinned by its multi-platform digest. MariaDB is a separate target that shares this
driver; see [MariaDB target](#mariadb-target).

**Server.** `targets/mysql/` runs one disposable container per project, labelled like
the PostgreSQL one and published on a loopback port, through the shared lifecycle
engine. The server starts with settings that make the sandbox inert and bounded:
`--event-scheduler=OFF` so no scheduled event runs, `--local-infile=0` and
`--secure-file-priv=NULL` so SQL can't read or write files, `--disable-log-bin`,
`--performance-schema=OFF`, a small InnoDB buffer pool, `--skip-name-resolve`, UTC as
the default time zone, and an explicit character set (`utf8mb4`), collation
(`utf8mb4_0900_ai_ci`) and `sql_mode`. The `sql_mode` defaults to 8.4's own and is a
setting, because it changes what a migration accepts; a baseline records the values it
was made with, and a rehearsal refuses a server that differs. The root password is
generated per runtime, passed through an owner-only file and never printed; the
application gets its own user with rights on the one database.

**Migrations and partial failure.** Plain SQL files come first, `YYYYMMDDHHMMSS_name.sql`
as on SQLite, run by the `mysql` client inside the container, which stops at the first
error and names its line. MySQL commits every DDL statement implicitly, so unlike
PostgreSQL and SQLite a failed file can't be rolled back: the statements before the
error stay applied. Rehearsal therefore writes a private dirty receipt before each file
and records the file in its own `_rehearsal_mysql_history` table only after it
succeeds. A failure, crash or cancellation leaves the receipt, the sandbox refuses
further migrations, and only `reset`, which recreates the database from the baseline,
clears it. Nothing is retried in place. Migration tools (Prisma, Drizzle, Knex,
TypeORM) follow plain SQL, each with its own history table, as on PostgreSQL.

**Knex and TypeORM migrations.** A project's own Knex or TypeORM migrations are code,
so `migrationTool` sends them through the
[isolated worker](#isolated-native-knex-migrations) instead of this loop, on either
engine. Knex's `knex_migrations` or TypeORM's `migrations` is then the only ledger:
there is no Rehearsal history table and no dirty receipt. A failed or interrupted worker
run can't be rolled back either, so the driver writes `native-migration-failure.json`,
stops the container and refuses `start`, `verify` and `migrate` until `reset`. On this
path root never reads or writes the sandbox's database: the restricted migration account
reads the ledger and loads the baseline's rows as well. Such a baseline is format 10 for
Knex and format 11 for TypeORM.

**Baselines and restore.** Records are the same NDJSON as PostgreSQL's. Rehearsal
replays the ledger's migrations on an empty database, then loads the rows in one client
session with `FOREIGN_KEY_CHECKS=0`, and checks every foreign key afterwards with a query
built from `information_schema`, because MySQL has no foreign-key check command. Unique
checks stay on: with `UNIQUE_CHECKS=0` InnoDB may skip checking secondary unique
indexes, so a replaced value that collides would load silently instead of failing the
restore. MySQL can't switch triggers off, so triggers are read from
`information_schema.TRIGGERS`, dropped before the load and recreated after it in their
original order, each under the `sql_mode` it was created with, and their definitions are
compared afterwards. `AUTO_INCREMENT` counters continue after the highest restored id. Every
table the replayed migrations create must be covered by the baseline, apart from the
target's own history table, and each table's row count is checked. Values round-trip by column type: integers, including `BIGINT UNSIGNED`, and
`DECIMAL` as exact strings; `FLOAT` and `DOUBLE` as numbers; `DATE`, `TIME`, `DATETIME`
and `TIMESTAMP` as strings in a UTC session; `BINARY`, `VARBINARY`, `BLOB` and `BIT` as
base64; `JSON` as JSON text; `ENUM` and `SET` as their strings. Generated columns are
left to the server. Spatial types are refused at first.

**Privacy.** The sanitization policy is the same KEEP or REPLACE decision for every
table and column. REPLACE produces a value of the column's MySQL type and length, and a
policy that misses a table or column the replayed schema has is refused, as on
PostgreSQL.

**Proof and Lab.** The application gets `DATABASE_URL` as `mysql://` plus host, port,
user, password and database variables, through `application.environmentVariables`
like every target. The Test Lab covers a passing migration, a failed one that leaves
DDL applied and needs `reset`, a restore failure, cancellation and timeout, drift, stop
and restart, two projects at once, and that other containers and volumes survive.

**Status.** `targets/mysql.mts` is the driver: configuration, the lifecycle actions and
the runtime marker, through the shared lifecycle engine. `targets/mysql/mysql_server.mts`
holds the pinned image, the server settings and the Docker and client arguments, and
`targets/mysql/mysql_plain_sql.mts` the plain SQL apply loop with its dirty receipts
and history rows. `targets/mysql/mysql_rows.mts` reads the tables and foreign keys from
`information_schema`, reads rows as one JSON array each, writes records back as INSERT
statements whose strings and bytes are hexadecimal literals, so no value depends on
escaping or `sql_mode`, and counts the rows that break each foreign key.
`targets/mysql/mysql_container.mts` owns the sandbox's container and volume. It creates
the volume with the project label before `docker run` creates the container, passes fresh
passwords through an owner-only file that it deletes once the container exists, and
waits until the real server, not the image's socket-only init server, answers and the
application user connects over TCP. It refuses to start over an existing container or
volume and removes what it created when startup fails. Stop, resume and removal act only
on resources with the project's label, through `targets/docker_owned_resources.mts`, which
PostgreSQL uses too. `targets/mysql/mysql_process.mts` bounds each Docker command.
`targets/mysql/mysql_restore.mts` checks a baseline's tables, columns and counts against
the replayed schema and runs the restore described above, and
`targets/mysql/mysql_runtime.mts` and `targets/mysql/mysql_status.mts` hold the
driver's restore plan, history check, receipts and status snapshot. The baseline's
format 9 contract is `baseline/mysql_baseline_contract.mts`, and the configuration block
is `project/configuration/configuration_mysql.mts`. A failed file is reported in the
same fixed form as PostgreSQL's, with MySQL's coarser SQLSTATEs classified separately.
`tests/integration/mysql_container.test.mjs` checks the container, restore and apply
loop against a real container when `REHEARSAL_MYSQL_CONTAINER_TEST=1` is set and the
pinned image is present; it never pulls.

### MariaDB target

`runtime.target: "mariadb"` runs MariaDB Community Server 11.8 LTS from the official
`mariadb:11.8` image, pinned by its multi-platform digest, through the MySQL driver. The
two engines share the wire protocol, the SQL these files build and the restore design, so
one driver serves both, and everything that differs is the engine's `MysqlEngine` profile
in `targets/mysql/mysql_server.mts`: image, release line, default `sql_mode` and
collation, the `sql_mode` names it accepts, server options, client and admin programs,
the image's environment variable prefix and the resource suffix. Configuration reads
`config.mariadb` into the same normalized `mysql` block, which names its engine, and the
driver refuses a block whose engine differs from `runtime.target`.

The differences the profile carries:

- **Isolation.** MariaDB refuses `--secure-file-priv=NULL` at startup, so the server gets
  `--secure-file-priv=/docker-entrypoint-initdb.d`, an empty folder owned by root that
  the server's user can't write, and `--skip-log-bin`.
- **Client.** The image has `mariadb` and `mariadb-admin` but no `mysql` program, and the
  client gets `--skip-print-query-on-error`, because otherwise it prints the failed
  statement, which may hold row values.
- **Rows.** MariaDB has no `CAST(... AS JSON)`: a `JSON` column is `LONGTEXT` with a
  `json_valid` check, which `mysqlTablesSql` reads back as `json`. Values are written as
  checked text, and foreign-key column lists are built with `JSON_EXTRACT`. `UUID`,
  `INET4` and `INET6` are carried as their text form.
- **Names.** Containers and volumes end in `-mariadb` and `-mariadb-data`, so a project
  id is at most 50 characters. The history table is `_rehearsal_mariadb_history`, the
  dirty receipt is `mariadb-migration-dirty.json`, and the doctor check is
  `mariadb-image`.

A MariaDB baseline is format 9 with `mysql.engine` set to `mariadb` and `version` to
`11.8`. Each target refuses the other's baseline by name. Failures are reported in the
MySQL form with `MariaDB` in the header, and the diagnostic provider stays `mysql`. The
application gets the same `mysql://` URL and `MYSQL_*` variables, and the status endpoint
kind stays `mysql`. `REHEARSAL_MARIADB_CONTAINER_TEST=1` runs the same integration test
against the MariaDB image.

## Native migration producers

Explicit configuration selects native producers; metadata discovery never imports
project migration configuration, schema or environment files. Prisma and the
separate Drizzle integration share `runtime/migrations/native/native_toolchain*` for complete bounded
resolved package fingerprints and `targets/native/native_migration_process.mts` for the
private process/cancellation/target/source/baseline boundary. Producer recipes own
their exact file inventory, generated closed configuration and actual CLI argv.
No recipe generates or repairs source history. Format 3 remains Prisma-specific;
format 4 records Drizzle's ordered native journal identities and raw receipt.
The [baseline owner](baselines.md#native-drizzle-baseline-format) and
[configuration contract](configuration.md#native-drizzle-migrations)
explain the qualified scope and unsupported cases.

## Identity claim pipeline

The stable `identity/claim.mts` facade exposes policy validation, deterministic planning,
and confirmed execution while keeping those responsibilities separate in `identity/claims/`:

1. `claim_contract.mts` defines the normalized policy, plan, database, and receipt types.
2. `claim_policy.mts` validates and normalizes the reviewed declaration.
3. `claim_plan.mts` binds the local matcher value to an immutable redacted review and
   digest without opening a database or Storage connection.
4. `claim_sql.mts` generates identifier-safe relational, JSON, signup-default, and path
   SQL without executing it.
5. `claim_identity_lookup.mts` performs read-only local Auth and reference discovery.
6. `claim_verification.mts` checks signup defaults and token-hook claim shapes.
7. `claim_executor.mts` alone owns the database transaction, Storage staging, rollback,
   commit, old-object cleanup, and final receipt.
8. `connect.mts` performs read-only, provider-neutral sign-in discovery and produces the
   redacted preview used by the interactive copied-account connection.

Repository contracts keep the facade at 50 lines or fewer and every identity-claim
stage at 600 lines or fewer. Provider callbacks and consumer application behavior stay
outside this pipeline.

## Privacy rule pipeline

The stable `baseline/privacy_engine.mts` facade preserves the documented privacy import
path while policy work is divided into fail-closed typed stages:

1. `privacy_contract.mts` defines normalized policy and execution types.
2. `privacy_recipe_validation.mts` normalizes only reviewed rule shapes;
   `privacy_policy.mts` validates complete policy structure.
3. `privacy_dependency_graph.mts` checks owner bindings, path mappings, sanitized digest
   inputs, cycles, and shared date groups.
4. `privacy_transforms.mts` implements deterministic pseudonyms and bounded paths.
5. `privacy_rule_registry.mts` explicitly registers every action and derivation kind;
   unknown kinds have no fallback execution path.
6. `privacy_structured_json.mts` owns bounded object, array, union, and dictionary rules.
7. `privacy_pipeline.mts` resolves reviewed bindings and executes rows, while
   `privacy_key.mts` owns the local secret-file boundary.

Repository contracts keep the facade at 50 lines or fewer and every privacy stage at
700 lines or fewer. Adding a rule requires its normalized type, validator, registered
handler, focused boundary tests, and documentation—without widening policy version 2.

## Adding something new

1. Put policy and reusable behavior in the domain that owns it.
2. Put target-specific implementation behind the target boundary.
3. Add its focused test under the matching `tests/unit/` domain.
4. Add an integration or contract test only when behavior crosses domains or becomes a
   public promise.
5. Update the documentation map when adding a new guide.

Run `npm run build` after changing TypeScript source. Tests import the generated package
code so the same JavaScript boundary consumers install is exercised locally.

## Isolated native Knex migrations

`runtime/migrations/native/knex/knex_history.mts` owns bounded native names, raw code/support inventory and
ledger-prefix validation. `knex_toolchain.mts` uses the shared native dependency
owner to bind and copy the actual Knex/pg closure without executing it. Format 5's
`knex_baseline_contract.mts` keeps source ledger provenance separate from current
code hashes and explicitly unavailable historical checksums. Existing formats and
native producers retain their contracts.

`targets/native/knex/knex_migration_process.mts` stages reviewed inputs and shared closure,
rechecks source/copy/baseline/target, and calls only the disposable worker.
`knex_worker_engine.mts` owns selected local daemon and fixed-image preflight before
reset/role mutation; `knex_worker_resources.mts` checks actual isolation metadata.
`knex_worker_process.mts` owns exact Docker ID, framing attachment and bounded
cleanup. `knex_worker_bootstrap.mts` supplies immutable worker programs: its private
Unix socket relays native pg traffic while genuine Knex runs in a separate child.
`runtime/migrations/native/knex/knex_worker_protocol.mts` and `knex_pg_broker.mts` own bounded backpressure,
fixed destination and PostgreSQL startup/session verification. No migration is
imported on the host, translated, unlocked or repaired.

The same worker can also speak the wire protocol MySQL and MariaDB share. Its MySQL
programs listen on the worker's own loopback interface instead of a Unix socket: a
MySQL driver treats a socket path as an already secure transport and would send the
password itself, and a worker without a network has no other interface.
`knex_mysql_protocol.mts` and `knex_mysql_broker.mts` own that transport on the host.
The server's greeting names the session. One handshake response is let through, and
only for the restricted account, its database and the server's authentication method,
under no program name but the worker's own, with TLS, compression, local file loading
and multiple statements refused. After it, only the commands a migration driver sends
are relayed.
These servers have no cancel request, so the caller ends a session that is still open
and proves it gone. `runKnexWorker` picks the broker from its `wire` option, which
defaults to PostgreSQL; `deployIsolatedMysqlMigrations` selects the other one.

`knex_restricted_role.mts` owns least-privilege database access and cleanup;
`knex_role_receipt.mts` binds a private role OID to project, cluster and database.
No PUBLIC/app ACL correction or name-only role adoption is allowed.
`knex_restricted_sql.mts` authenticates TCP sessions directly as the phase role,
with private credentials, the bound engine and exact target identity. Worker,
restore, verification, application and application-query roles have separate receipts binding
project, cluster, database and role OIDs; an unknown role is never adopted. Nested
work in the same phase reuses only its exact current ownership binding. Ledger
reads and verification use the verification role; schema preparation and migrations
use the worker role. Neither path uses an administrator connection plus `SET ROLE`.

On MySQL and MariaDB that job belongs to `knex_mysql_account.mts`. MySQL caps an
account name at 32 characters, which leaves no room for a phase suffix, so one
account, `rehearsal_knex_<hash>` for any host, serves the worker, restore and
verification phases one at a time. It holds every privilege on the sandbox's one
database, with the `_` of the name escaped so the grant matches no sibling database,
and nothing else: no global, table, column or routine privilege, no role and no
proxy. `knex_mysql_account_receipt.mts` binds the account to its project, engine,
database and the place it was created in, in a private write-once file
(`knex_private_record.mts` holds the owner-only file rules). On MySQL that place is
the server's `server_uuid`, which its data directory keeps. MariaDB's `server_uid` is
a hash of the network card's address and the port, so it changes when a container is
stopped and started; there the receipt names the container, whose id and one data
volume are fixed when it is created. The receipt is written before the account is
created, so a first phase that stops early is finished by the next one; an account
without its receipt is never adopted. The account is created locked. A phase opens
it under a fresh password and, whatever happened, locks it again under a password
nobody keeps, ends its sessions one by one and proves them gone. Before and after
each phase the server's own tables must show exactly that shape. A server where
something else reaches past the one database is refused: an anonymous account, a
loadable function, a foreign server, a storage engine that keeps data outside the
server's files, a mandatory role or `PUBLIC` grant, a running event scheduler or
local file loading. `knex_mysql_sql.mts` holds the two clients, both inside the one
verified container. The administrator's uses the socket with no database selected
and an empty `sql_mode` of its own; it reads the server's tables and changes only
this account, so it never resolves or runs anything a migration made. The account's
own uses TCP and runs everything that reads or writes what migrations own; its
password reaches the client through the `docker` client's environment, never an
argument. `knex_phase_scope.mts` carries the open phase for both engines.

`targets/mysql/mysql_isolated_runtime.mts` is what the MySQL driver calls when
`migrationTool` is set, for either tool on either engine. `isolated_migration_tools.mts`
gives it the tool's profile for that engine. For Knex that is baseline format 10, the
mysql2 toolchain, and the ledger query and parser of `knex_mysql_history.mts`; for
TypeORM it is format 11, TypeORM's own mysql2 toolchain check, and
`typeorm_mysql_history.mts`. The engine's client prints rows as tab-separated text, so
each query prints every name as hex under a session `sql_mode` of its own. Knex's also
prints each time in UTC, under a session time zone of its own, and TypeORM's prints each
timestamp as text. One line that isn't exactly a row refuses the whole ledger, and the
rows then take the same checks as a PostgreSQL ledger.
`isolatedWorkerSpec` in `targets/native/isolated_worker_tools.mts` picks the worker
programs for the tool and the database, and refuses a tool whose driver doesn't serve
that database. Knex's mysql2 programs serve both engines. TypeORM names its driver type,
`mysql` or `mariadb`, in the data source, so `typeorm_worker_child.mts` builds one child
per database from one template. `deployIsolatedMysqlMigrations` in
`knex_migration_process.mts` shares its staging, rechecks and worker call with the
PostgreSQL deploy, and adds the account's worker phase and the MySQL wire. Each phase
starts with the driver's full ownership proof of the container; everything inside the
phase then confirms that this exact container id is still running. The row restore is
`mysql_restore.mts` with the phase's client in place of root's, inside one phase.

Root stays out of the database because of what a migration may leave there. A view
under the ledger's name that calls an `SQL SECURITY INVOKER` function runs as whoever
reads it, and a trigger body recreated after the row load would be defined by whoever
recreates it. Read or restored by root, both would run migration code with the
administrator's rights, so the restricted account does both and root's connection
selects no database. Views, triggers and routines therefore carry the account as their
definer and keep working for the application user while the account is locked; the
server refuses another definer. MariaDB places a table's files where its
`DATA DIRECTORY` option says without the `FILE` privilege MySQL asks for, which
reaches no further than the container: it mounts nothing but its own volume.
`knex_failure_recovery.mts` keeps a failed or interrupted run for both database
families: it writes the failure receipt and stops the container, and removes nothing
before `reset`.

`postgresql_restore.mts` builds the COPY stream for the shared restore runner. For Knex it
uses the separate restore role, temporarily granted only PostgreSQL 17 `SET` permission
on `session_replication_role`. Catalog checks prove the permission absent before
work, present during restore, and revoked afterward. Credentials are disabled and
owned database sessions terminated/checked even on failure or cancellation. No
superuser, bypass-RLS or administrator membership is granted. Verification receives
SELECT permissions without restore capability; application credentials allow DML
without administrative access. Successful application credentials remain usable
across repeated start/verify calls, independently of ephemeral phase cleanup.
`knex_application_credential.mts` stores the owner-private generation/cluster/database/
role-OID-bound credential; repeat calls authenticate that same credential without
password rotation. Changed generation, identity or failed authentication refuses
reuse without disabling a previously live application login. Only reviewed reset
or repair may establish a replacement credential.
`knex_application_configuration.mts` captures the persistent application environment
before entering the separate ephemeral `application_query` role. Configuration
adapters receive that frozen user environment while their Core-provided SQL callback
uses the temporary query role, with DML but no CREATE or restore-parameter privilege.
Query-role login is always disabled and its sessions terminated/checked on success,
failure or cancellation; existing application connections and credentials are not
terminated or rotated. Publishing the generated environment uses the captured
application identity, never the temporary query credential. Persistent Core SQL is
limited to the fixed session-user authentication probe; user-object evaluation is
refused on that credential. Runtime adapters cannot override generated PostgreSQL
credential variables. Adapter JavaScript remains owner-trusted host code, not part
of the migration worker sandbox; custom clients it opens are not Core SQL callbacks. Administrative transport pins `search_path=pg_catalog`, disables psql startup files
and password prompting, and qualifies its metadata functions/relations. It is
confined to fixed catalog,
permission and credential operations; it never evaluates migration-owned relations.

Each private phase has a monotonic 120-second deadline combined with operation
cancellation. Reset closes each worker scope before entering subsequent verification,
row restore and application configuration; the whole reset is not a worker phase.
Knex reset replay refuses entry from an already active role scope before preparation.
Prerequisite/schema/finalization hooks remain worker-authenticated in their own bounded
scopes, and native replay owns its worker scope. Sibling phases receive their own
120-second budgets. Genuinely nested phases, including application configuration queries,
inherit the earlier parent deadline; explicit budget checks refuse dispatch even when the event loop delays an abort timer. Bounded
catalog cleanup remains permitted after expiry or cancellation;
nested worker and COPY work share its signal. COPY has an owned termination/kill
path and phase cleanup verifies backend absence. Synchronous adapter/query contracts
retain bounded seven-second transport/five-second statement limits and observe
cancellation before and after a query; they are not instantaneously interruptible.
These implementation contracts alone do not demonstrate PostgreSQL isolation.
Qualification requires independent real SDK, SQL-privilege, data-preservation and
adversarial cancellation acceptance for the exact release and supported environment;
mocked tests and builds do not establish that evidence.
`runtime/migrations/native/knex/knex_failure_diagnostic.mts` owns closed host-generated native failure
phase/stage/reason evidence. Private error branding and bounded aggregate traversal
preserve the first origin separately from cleanup uncertainty. The target manager
emits one invocation-nonce-bound frame; the CLI validates it before text summarization
and exposes optional `error.context.nativeFailure`, without changing existing error
codes or inventing SQLSTATE. Frame bytes/nonces are removed from public prose and
never enter migration-worker inputs or environment. Worker/provider logs cannot
supply trusted evidence; unknown errors remain explicitly unclassified. This is
diagnostic evidence, not permission, cleanup proof or a claim of root cause.

`targets/native/knex/knex_worker_observation.mts` owns one bounded private failure
observation, separate from the existing native-failure schema and first origin.
It records attachment exit/signal (not the inner child's OS outcome), result frame,
cancellation/deadline observations, broker outcome and verified container state,
with separate attachment/backend/worker cleanup confirmations. Container state is
the ownership-verified snapshot after attachment/backend cleanup and before
worker stop/removal. Earlier attachment cleanup may already affect that state;
it does not establish the inner child's original OS outcome. It is projected only
after the existing complete ownership/isolation assertion; unknown values remain
null. A private nonce-bound stderr frame is removed from prose and
validated by the CLI before its additive `error.context.knexWorkerFailureObservation`.
Invalid, duplicate or foreign frames cannot supply that context. Older clients can
ignore the additional context field.

The child can report only fixed input/load/migrate/destroy hints and enumerated
failure categories over a bounded private pipe. The result frame is published
immediately at child exit. After a failed exit, at most 25 milliseconds permits
optional hint-pipe drain before stream/socket closure, within the unchanged
120-second execution deadline. Both hints and
categories are explicitly untrusted; they never supply trusted provider causes,
SQLSTATE, permission or acceptance evidence. Invalid or unavailable hints do not
change execution or its first failure.
No raw error, message, code/name, SQL, argv, credential, output or container
`State.Error` is retained. The observation cannot establish whole-target teardown
or qualification; required independent physical checks remain separate.

`knex_failure_recovery.mts` attempts owned shutdown even if failure recording fails;
missing metadata never authorizes resetting retained resources. Target failure
keeps data/recovery, and unknown worker cleanup blocks destructive reuse. See the
[configuration owner](configuration.md#native-knex-migrations)
for the explicit security, resource and qualification boundaries.

Knex isolation qualification must include an ordinary SERIAL and an identity-column
restore with nontrivial values, followed by a default insert proving both next
sequence values. Restricted COPY selects CONTINUE IDENTITY and uses catalog-guarded
setval instead of ownership-dependent TRUNCATE RESTART IDENTITY. Other producers
retain their existing restart behavior. The adversarial PostgreSQL fixture must
also install an invoker `public.has_parameter_privilege(text,text,text)` overload
that records `session_user` in an owned canary table when called. Fixed administrative
metadata/credential cleanup must never invoke it or produce a privileged canary
row, including with poisoned ambient PGOPTIONS/startup-file settings. These are
required real-database observations, not established by mocked transport tests.

Application-query qualification must keep a prior legitimate application connection
open, invoke migration-owned SQL through the configuration callback that disables
statement_timeout and exceeds its bound, then independently verify the temporary
query role has no remaining backends while the original application connection,
password and generated DATABASE_URL remain unchanged. Mocked phase-routing tests
show callback/cleanup selection only; they do not prove PostgreSQL termination.

## Synthetic managed-protocol prototype

Development builds advertising `rehearsalContracts.managedPrototype: 1` expose a
local protocol prototype. It is paused, so the default `--help` leaves its commands out;
`--help --verbose` lists them. It accepts only its fixed generated 100-row synthetic
input. It is not a hosted service, a customer-data upload path, a network sandbox
or proof of tenant isolation, hard memory limits or service cost.

```bash
npx --no-install @rehearsal-db/core managed example --json > synthetic-request.json
npx --no-install @rehearsal-db/core managed plan --proposal=synthetic-request.json --json
npx --no-install @rehearsal-db/core managed prototype --proposal=synthetic-request.json \
  --confirm-managed=<consentSha256-from-plan> --json
```

The exact confirmation binds the input, tenant, expiry and quotas. Changed or
expired requests require a fresh plan. The worker has bounded runtime and output;
cancellation stops the owned worker and attempts cleanup. A cleanup failure is
reported as quarantined, never successful cleanup. Its returned recovery request
and confirmation may be reviewed and supplied to `managed recover --proposal=... \
--confirm-managed=... --json`. Recovery refuses changed ownership, a live worker,
foreign files or a mismatched receipt; it never recursively removes unknown data.
An overdue recovery deadline is reported for review, not automatically deleted.
Keep retained paths and recovery receipts until cleanup is confirmed.
