# What Rehearsal can do

This catalog records released capabilities. For intended or paused work, use the
[roadmap](roadmap.md); for installation, start with [Getting started](getting-started.md)
or [VS Code Starter](vscode.md).

## Published release snapshot

Core and Starter have independent versions and distribution channels. Each entry is verified in its own channel.

| Component            | Version    | Official distribution and notes                                                                                                                                                   |
| -------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core CLI             | **2.11.0** | [npm](https://www.npmjs.com/package/@rehearsal-db/core/v/2.11.0) · [GitHub release](https://github.com/Ddupasquier/rehearsal-db/releases/tag/v2.11.0)                             |
| Free VS Code Starter | **1.4.0**  | [Marketplace](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db) · [GitHub VSIX](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v1.4.0) |

Core is MIT-licensed. Included Starter features are free indefinitely for personal and
commercial development without an account, card or trial. See [Updates](updating.md)
for origin verification, compatibility and upgrade instructions.

## Prisma 7 and Prisma 8 · separate supported profiles

**Prisma Migrate 7.10.1 remains supported alongside Prisma 8 RC.** Select each profile
explicitly; upgrading does not convert an existing project's migration history.

Prisma 8 uses the exact **8.0.0-rc.25** ORM/PostgreSQL SDK profile, connected linear
application graphs and hash-based baseline identities. Its review excludes SQL source
navigation, SQL Insights and impact measurements. Other SDK versions, graph profiles
and hosts are not implied. See [Prisma 7 configuration](configuration.md#native-prisma-migrations)
and [Prisma 8 configuration and qualified limits](configuration.md#native-prisma-8-migrations).

## Core · prepare a useful, safe copy

| Capability                    | What is included                                                                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project setup                 | Guided discovery, Doctor, safe scaffolding, [first-baseline drafts](baselines.md#draft-the-first-baseline), custom paths and [typed configuration](configuration.md)                         |
| Command inspection            | Configuration-independent [command requirements and recorded receipts](commands.md#command-capabilities-and-recorded-receipts); runtime state remains unknown.                               |
| Verified starting copies      | Immutable generations, checksums, history checks, inspection and refresh; see [Baselines](baselines.md)                                                                                      |
| Privacy transformations       | Stable pseudonyms, replacement, exclusion, date shifting and structured-data rules; see [Sanitization](sanitization.md)                                                                      |
| Production-shaped preparation | Separately approved restricted readers, extraction and access retirement; see [source boundaries](production-source.md)                                                                      |
| Representative datasets       | Smaller datasets preserving relationships, with optional shape and coverage evidence; see [dataset configuration](configuration.md)                                                          |
| Supabase files and identities | Approved [Storage capture](baselines.md#storage-and-privacy), local provider sign-in and reviewed copied-account association; see [authentication](configuration.md#supabase-authentication) |

## Core · rehearse the change and the application

| Capability                  | What is included                                                                                                                                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration workflows         | Exact SQL histories, native Prisma 7/8, Drizzle and Knex PostgreSQL profiles; see [toolchains](#supported-environments-and-toolchains)                                |
| File-based rehearsals       | Owned SQLite snapshots, sanitized baselines and reviewed SQL migrations [without Docker](sqlite.md)                                                                   |
| Database behavior           | Schema, rows, relationships, sequences, declared prerequisites, triggers and [security expectations](runtime-policies.md)                                             |
| First sample rehearsal      | [`rehearsal try`](commands.md#try-a-sample-rehearsal) runs a complete rehearsal on bundled synthetic SQLite data                                                      |
| Full rehearsal              | Restore the baseline, apply approved candidates, verify and run the application proof; try the [tutorial](tutorial.md)                                                |
| Run results                 | One-line `run`, `verify` and `reset` results that name a failed SQL migration on PostgreSQL or Supabase, shown again by [`rehearsal result`](commands.md#run-results) |
| Pull request rehearsals     | A [GitHub Action](ci.md) rehearses a pull request's pending SQL, Prisma 7, Drizzle and Knex migrations on a GitHub-hosted runner from committed synthetic records     |
| Existing sandbox migrations | Apply approved candidates without resetting local edits; see [CLI commands](commands.md)                                                                              |
| Application proofs          | Project tests, HTTP assertions, readiness and hands-on sessions; see [Standalone workflow](standalone-workflow.md)                                                    |
| Dependent databases         | Declared dependencies, ordered startup/migration and reverse-order stopping; see [configuration](configuration.md)                                                    |
| Migration review            | Optional static warnings and supported read-only sandbox [impact measurements](commands.md#static-migration-insights)                                                 |

Warnings and measurements help review; they do not guarantee correctness. Your proof
command determines which application behavior is exercised.

## Core · control local resources and recovery

| Capability                   | What is included                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime choice and retention | PostgreSQL/Supabase profiles, engine discovery, start/stop, verify, reset, discard and lifecycle policies; see [Runtime lifecycle](runtime-lifecycle.md)             |
| Resource review              | Owned environment, container, volume and image inventory with available [CPU, memory and disk measurements](runtime-lifecycle.md#reading-resource-measurements)      |
| Reviewed cleanup             | Baseline generations, selected runtime data and eligible unused images with protection settings; see [Local Resources](runtime-lifecycle.md#local-resources-manager) |
| Qualified VM controls        | Colima startup, owned-idle stopping and explicit shared-VM [shutdown review](runtime-lifecycle.md#shut-down-the-vm-explicitly)                                       |
| Concurrent work              | Cooperative leases, optional measured-capacity admission and reviewed dead-holder recovery; see [capacity settings](configuration.md#measured-capacity-admission)    |
| Restore preparation          | Optional verified COPY-encoding cache and [baseline-size inspection](configuration.md#verified-copy-encoding-reuse-and-baseline-sizing)                              |
| Recovery and automation      | Cancellation, retained failure state, redacted support reports, versioned JSON, exit codes and [ESM/TypeScript APIs](typescript.md); see [commands](commands.md)     |
| Release checks               | Interactive CLI notices, opt-in guide checks and official update links; see [Updates](updating.md)                                                                   |

An experimental **synthetic-only local managed-protocol prototype** is also included.
Its [limited interface](commands.md#synthetic-managed-protocol-prototype) is separate
from normal rehearsals; it is not a hosted service or customer-data upload path.

## VS Code Starter · the visual workbench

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

| Area                           | Support owner                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node and local platforms       | Node 22/24/26; macOS/Linux and the WSL 2 preview. See [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md) for exact hosts and versions |
| PostgreSQL and Supabase        | Local container targets; [configuration](configuration.md) owns prerequisites and profiles                                                                                 |
| SQLite                         | Separate native binding, file and memory-supervision limits; see [SQLite requirements and scope](sqlite.md)                                                                |
| Prisma Migrate 7.10.1          | [Native Prisma 7](configuration.md#native-prisma-migrations)                                                                                                               |
| Prisma 8 RC · 8.0.0-rc.25      | [Compiled PostgreSQL graphs and qualified host scope](configuration.md#native-prisma-8-migrations)                                                                         |
| Drizzle PostgreSQL             | [Native Drizzle versions and constraints](configuration.md#native-drizzle-migrations)                                                                                      |
| Knex PostgreSQL · 3.3.0        | [Isolated worker, exact pins and limits](configuration.md#native-knex-migrations)                                                                                          |
| Desktop editor and VM controls | [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md) and [Runtime lifecycle](runtime-lifecycle.md)                                      |

General platform support does not qualify every native SDK or binding. Use an older
release's bundled documentation when its behavior differs.

## Where Rehearsal is heading

The [roadmap](roadmap.md) distinguishes queued, planned and paused work from features
available in the releases above.
