# Where Rehearsal is heading

See [released capabilities](capabilities.md) for what you can use today.
Core and the features included in Starter stay free.

<a id="read-the-status-not-a-promise"></a>

## How to read this roadmap

The next priority is set. The work after that has no fixed order or delivery dates.
Check [releases and updates](updating.md) before relying on a feature in your project.

## Intended improvements

### Next

Make it easier to run Prisma, Drizzle and Knex with pnpm, Yarn and Bun.
The first goal is to support pnpm’s default linked installs. For Yarn Plug’n’Play
and Bun, the goal is to verify which setups work and explain how to proceed when
a setup is unsupported.

### Queued

- Run TypeORM migrations on PostgreSQL.
- Read migration histories from dbmate, golang-migrate and Flyway.
- Run Prisma and Drizzle migrations on [SQLite](sqlite.md), then evaluate which
  workflows can run locally for Cloudflare D1 and Turso.
- Support plain SQL migrations on MySQL first, then migration tools. Verify
  MariaDB separately.

### Longer term

- Explore local rehearsals for Microsoft SQL Server and MongoDB.
- Test more local container engines.
- Follow TypeORM with Kysely, Sequelize and node-pg-migrate.
- Read migration histories from Django, Alembic and Rails (Active Record).
- Explore [managed runs](#efficient-local-execution-and-optional-managed-runs)
  for workloads that strain a laptop.

## Efficient local execution and optional managed runs

Rehearsal has no hosted service for running your workloads. The optional
[GitHub Action](ci.md) already runs on a GitHub-hosted runner using sample
data you commit.

## Database and engine qualification

Check the [support matrix](capabilities.md#supported-environments-and-toolchains)
for tested combinations. Detecting an engine does not establish that every database
or cleanup operation works with it. See [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
for platform details and [Troubleshooting](troubleshooting.md) for
known problems.

## Follow releases and shape the direction

[Share feedback](https://github.com/Ddupasquier/rehearsal-db/issues/256)
about the workflow you need. Use fictional examples and leave out private project data.
