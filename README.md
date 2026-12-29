<p align="center">
  <img src="https://raw.githubusercontent.com/Ddupasquier/rehearsal-db/main/docs/assets/github-banner.gif" width="600" alt="Animated Rehearsal logo: a database, half solid and half dashed, with a play button, beside the name rehearsal" />
</p>

<h1 align="center">Rehearsal</h1>

<p align="center"><strong>Test database migrations before you deploy.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rehearsal-db/core"><img alt="npm version" src="https://img.shields.io/npm/v/%40rehearsal-db%2Fcore?style=flat-square&logo=npm&logoColor=white&labelColor=1c2a34&color=287b5c" /></a>
  <a href="https://www.npmjs.com/package/@rehearsal-db/core"><img alt="Monthly npm downloads" src="https://img.shields.io/npm/dm/%40rehearsal-db%2Fcore?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=1c2a34&color=287b5c" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/npm/l/%40rehearsal-db%2Fcore?style=flat-square&labelColor=1c2a34&color=287b5c" /></a>
  <a href="https://ddupasquier.github.io/rehearsal-db/"><img alt="Read the documentation" src="https://img.shields.io/badge/docs-read_the_guide-269fab?style=flat-square&labelColor=1c2a34" /></a>
</p>

<p align="center">
  <a href="https://ddupasquier.github.io/rehearsal-db/">Read the documentation</a> ·
  <a href="https://ddupasquier.github.io/rehearsal-db/vscode/">Free VS Code Starter</a> ·
  <a href="https://www.npmjs.com/package/@rehearsal-db/core">View on npm</a> ·
  <a href="https://github.com/Ddupasquier/rehearsal-db">Source on GitHub</a>
</p>

Your migration passed on an empty database. Production won't be empty. Making email
addresses required can work on an empty table and fail on the first account with a
missing email. **Rehearsal** lets you catch that failure before
deployment. It loads sample rows you review into a disposable database, applies
your pending migrations in order and runs your tests.

Use **Core** in the terminal or the free [VS Code Starter dashboard](docs/vscode.md)
to run the same workflow.

## Try a sample

The bundled SQLite demo needs no project or Docker. Use a
[supported Node.js 24 or 26 build](https://ddupasquier.github.io/rehearsal-db/sqlite/#requirements)
with `lsof` and `ps` on macOS, Linux or Windows inside WSL 2. Node.js 22 can't run
this demo.

```bash
npx @rehearsal-db/core try
```

Look for `✓ Rehearsed 1 migration · proof passed (node proof.mjs)` and the elapsed
time. The [sample](docs/commands.md#try-a-sample-rehearsal) uses a temporary
library database and removes it after a successful run.

## Use it in your project

Choose the [setup guide for your database and migration tool](https://ddupasquier.github.io/rehearsal-db/capabilities/#1-how-do-you-write-your-migrations).
For PostgreSQL, Supabase, MySQL or MariaDB, use Node.js 22, 24 or 26 with npm and a
running Docker-compatible engine. PostgreSQL needs the local `postgres:17-alpine`
image, and MySQL and MariaDB the pinned `mysql:8.4` and `mariadb:11.8` images.
Supabase needs the supported Supabase CLI. SQLite uses the demo's runtime
requirements and plain SQL migrations.

Run these commands in the folder with your app's `package.json` and migrations.

```bash
npm install --save-dev @rehearsal-db/core
npx @rehearsal-db/core
```

The first command installs Core. The second opens the guide. Choose **Set the
stage** to preview your settings, then prepare your sample data and review the
migrations to run. [Getting started](docs/getting-started.md) walks through it.

## What it works with

| What                           | Support                                                                                                                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Databases                      | PostgreSQL, Supabase, SQLite files, MySQL 8.4 and MariaDB 11.8                                                                                                                                                                                    |
| Migrations                     | Plain SQL on all five. PostgreSQL also supports Prisma, Drizzle, Knex, TypeORM, dbmate, golang-migrate and Flyway; SQLite also supports dbmate, Flyway, D1, Drizzle and Prisma; MySQL and MariaDB also support Prisma, Drizzle, Knex and TypeORM. |
| Computers                      | macOS, Linux and Windows through WSL 2 (preview)                                                                                                                                                                                                  |
| Hosted database URLs           | Intentionally rejected as rehearsal targets                                                                                                                                                                                                       |
| MongoDB, SQL Server and others | Currently unsupported                                                                                                                                                                                                                             |

Check [Compatibility](COMPATIBILITY.md) for exact versions and platform limits.

## What a rehearsal checks

- **Local runs.** Review the pending migrations before running them in the terminal
  or VS Code. Core rejects hosted database targets and filters inherited credentials.
  Your app and tests can still load their own `.env` files. Check their
  [local settings](docs/troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).
- **Sample data.** Start with fictional rows, including cases that might break your
  migration. [Preparing data from a real source](docs/production-source.md) requires
  separate approval.
- **Optional CI.** The [GitHub Action](docs/ci.md) automatically confirms and runs
  pending migrations on a GitHub-hosted runner using synthetic or reviewed,
  sanitized inputs you commit.

A passing run covers the data and tests you provided. Rehearsal is not a backup system
or a deployment tool. Keep backups and review changes before deploying.

## Cost and updates

Core is open source under the [MIT license](LICENSE). Starter is free indefinitely
for personal and commercial development with no account, card or trial.

Interactive Core commands check npm for updates. Set `REHEARSAL_UPDATE_CHECK=off`
to disable this check. The extension has [separate update settings](docs/vscode.md#optional-automatic-updates).

## Learn more

- [Hands-on tutorial](docs/tutorial.md) — break and fix a PostgreSQL migration with Docker.
- [Documentation index](docs/README.md) — find commands, configuration, updates and troubleshooting.
- [Contributing](CONTRIBUTING.md) — work on Rehearsal itself.

## Get help

Run `npx @rehearsal-db/core support` in your project. Review the report before
sharing it in a [GitHub issue](https://github.com/Ddupasquier/rehearsal-db/issues).
Never share rows, credentials, connection strings, private migrations or baseline
files. Report [security problems privately](SECURITY.md).
