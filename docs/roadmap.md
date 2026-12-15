# Where Rehearsal is heading

The **[shipped-capability catalog](capabilities.md)** describes what you can install and
use today. This page describes intended outcomes and their current availability.

The MIT CLI and all included free Starter features stay free.

## Read the status, not a promise

| Status       | What it means                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------- |
| **Queued**   | A defined enhancement has implementation work or a draft ready to continue; it is not released. |
| **Planned**  | A product direction or integration is intended, with design or verification still ahead.        |
| **Paused**   | Work is preserved but is not in active delivery.                                                |
| **Research** | Feasibility and a support contract must be established before a product commitment.             |

These are availability labels, not delivery dates. Release notes and the capability
catalog are updated when a feature actually ships. The linked discussions and pull
requests provide detail; a passing build or an open pull request is not a release.

## Intended improvements

The current focus is reliable onboarding and feedback from early users. Prisma Migrate 7
and the separate Prisma 8 RC profile are [released capabilities](capabilities.md).
Command inspection and review without a ready engine are available in
[Core 2.6 and Starter 1.1](capabilities.md), and Core 2.7 adds a first sample rehearsal
with `rehearsal try` and a one-line result for each run. Core 2.8 adds a
[GitHub Action](ci.md) for pull requests and SQLite setup, and Starter 1.2 rehearses a
migration from the editor. Core 2.10 adds Knex migrations in an isolated worker and
first-baseline drafts, and Starter 1.3 reviews Knex migrations. Core 2.11 drafts first
baselines for every supported migration tool and rehearses Drizzle and Knex pull requests,
and Starter 1.4 names a failed migration and keeps waiting counts current. Feature work
resumes after these releases, alongside bug fixes and setup improvements.

Next up is running the supported migration tools from pnpm, Yarn and Bun installs.
Longer-term priorities are reliability, database targets, broader container support,
then further ORM integrations. The statuses below describe availability, not a schedule.

| Intended outcome                                                   | Status      | Follow the work                                                                                                                    |
| ------------------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Run Prisma, Drizzle and Knex from pnpm, Yarn and Bun installs**  | **Planned** | [Supported environments](capabilities.md#supported-environments-and-toolchains)                                                    |
| **Rehearse MongoDB projects**                                      | **Planned** | [MongoDB](https://github.com/Ddupasquier/rehearsal-db/issues/164)                                                                  |
| **Rehearse MySQL and MariaDB projects**                            | **Planned** | [MySQL](https://github.com/Ddupasquier/rehearsal-db/issues/161), [MariaDB](https://github.com/Ddupasquier/rehearsal-db/issues/162) |
| **Use more local container engines**                               | **Planned** | [Container qualification](https://github.com/Ddupasquier/rehearsal-db/issues/167)                                                  |
| **Rehearse TypeORM, then Kysely, Sequelize and node-pg-migrate**   | **Planned** | [Supported migration tools](capabilities.md#1-how-do-you-write-your-migrations)                                                    |
| **Rehearse dbmate, golang-migrate and Flyway histories**           | **Planned** | [Supported migration tools](capabilities.md#1-how-do-you-write-your-migrations)                                                    |
| **Rehearse Prisma and Drizzle on SQLite, Cloudflare D1 and Turso** | **Planned** | [SQLite today](sqlite.md)                                                                                                          |
| **Understand Django, Alembic and Rails / Active Record histories** | **Planned** | [Native migration integrations](https://github.com/Ddupasquier/rehearsal-db/issues/174)                                            |
| **Run demanding rehearsals away from your laptop**                 | **Planned** | [Managed-execution direction](#efficient-local-execution-and-optional-managed-runs)                                                |
| **Offer optional Pro editor workflows**                            | **Paused**  | [VS Code Starter](vscode.md)                                                                                                       |

Use [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
for supported environments and [Troubleshooting](troubleshooting.md) for known problems.

## Efficient local execution and optional managed runs

Local resource controls and essential safety remain part of the free workflow.
Optional remote execution is a planned direction, not an available hosted service.
The included [synthetic-only local prototype](commands.md#synthetic-managed-protocol-prototype)
does not authorize customer-data uploads. A future service needs its own explicit
consent, isolation, retention and spending boundaries.

## Database and engine qualification

Additional database, runtime, identity-provider and migration-tool integrations require
their own reviewed capability contracts and independent acceptance. Research or a roadmap
ticket is not a support claim. Beyond the released [SQLite workflow](sqlite.md),
intended database work includes MongoDB, [MySQL](https://github.com/Ddupasquier/rehearsal-db/issues/161),
[MariaDB](https://github.com/Ddupasquier/rehearsal-db/issues/162) and
[SQL Server](https://github.com/Ddupasquier/rehearsal-db/issues/163). Each family needs
its own [capability contract](https://github.com/Ddupasquier/rehearsal-db/issues/159)
and evidence before it appears in the released catalog.

Broader container support follows database targets and precedes further ORM expansion.
Cross-platform behavior and measured resource use will guide engine choices; detecting
a vendor alone does not establish compatibility or lower VM pressure.

The current [standalone workflow](standalone-workflow.md) already covers the released
source-to-sandbox journey. Its source-access, privacy, Storage, identity and application
proof boundaries remain in force as future integrations are added.

## Follow releases and shape the direction

Use [Releases and updates](updating.md) to install or check changes. For a missing
workflow, [open a feature request](https://github.com/Ddupasquier/rehearsal-db/issues)
describing the outcome you need.
