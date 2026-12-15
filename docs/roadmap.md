# Where Rehearsal is heading

See [released capabilities](capabilities.md) for what you can use today.
Core and the features included in Starter stay free.

<a id="read-the-status-not-a-promise"></a>

## How to read this roadmap

**Planned** work has no fixed delivery date. Check [releases and updates](updating.md)
before relying on a feature in your project.

## Intended improvements

The next priority is support for migration tools installed with pnpm, Yarn and Bun.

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

Use [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
for supported environments and [Troubleshooting](troubleshooting.md) for known problems.

## Efficient local execution and optional managed runs

Rehearsal has no hosted service for running your workloads. The optional
[GitHub Action](ci.md) already runs on a GitHub-hosted runner using sample
data you commit.

## Database and engine qualification

Only use combinations listed in the [support matrix](capabilities.md#supported-environments-and-toolchains)
for a supported workflow. Detecting an engine does not establish that every database
or cleanup operation works with it.

## Follow releases and shape the direction

[Share feedback](https://github.com/Ddupasquier/rehearsal-db/issues/256)
about the workflow you need. Use fictional examples and leave out private project data.
