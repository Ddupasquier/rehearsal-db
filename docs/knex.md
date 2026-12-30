# Test Knex migrations before you deploy

This walkthrough is for projects that use Knex migrations with PostgreSQL and the `pg`
driver. Knex migrations are JavaScript, so Rehearsal runs them with Knex's own
`migrate.latest()` inside a locked-down Docker container that can reach only Rehearsal's
private PostgreSQL database. Rehearsal loads safe sample data into that database first,
then runs your tests.

Using Knex with MySQL or MariaDB and the `mysql2` driver? The same worker runs your
migrations there from Core 2.21.0, with different setup steps:
see [Knex migrations on MySQL and MariaDB](mysql.md#knex-migrations).

## A failure an empty database hides

Say a counter was created as `bigint` and a migration narrows it to a regular integer:

```js
exports.up = (knex) =>
  knex.schema.alterTable("page_views", (table) => {
    table.integer("count").alter();
  });
```

`knex migrate:latest` passes on an empty database and on small test counts. In production
one page has been viewed three billion times, which doesn't fit in an integer, and
PostgreSQL stops the migration:

```text
ERROR:  22003: integer out of range
```

Rehearsal runs the migration against rows like the ones you really have, so the oversized
value is caught on your computer.

## What you need

- **macOS, Linux or WSL 2** with Node.js 22, 24 or 26. Check the
  [supported versions](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#database-and-migration-profiles)
  for the migration tool and worker.
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **Two images, downloaded once.** Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  docker pull node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
  ```

  The second is the exact Node.js image the isolated worker uses.

- **These exact packages installed in your project**: `knex` 3.3.0 and `pg` 8.23.1.
  npm, pnpm, Bun and Yarn installs work, except Yarn Plug'n'Play; see
  [package managers](configuration.md#package-managers).
- **Your migrations as `.cjs` files** directly in one folder, with plain ASCII names,
  applied in Knex's filename order. Support files in subfolders are fine. TypeScript or
  ES module migrations and custom migration sources aren't supported.
- **Knex's default history table**, `public.knex_migrations`.
- **Core 2.10.0 or later**, and Starter 1.3.0 or later if you use VS Code. Drafting
  sample data and the GitHub Action need Core 2.11.0 or later.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Create your settings file

Install your project's dependencies, then open Rehearsal's guide.

```bash
npx @rehearsal-db/core
```

Choose **Set the stage**. Review the proposed `rehearsal.config.mjs` and confirm
to create it.

**On Core 2.11.0**, set `runtime.target` to `"postgresql"` and add the
Knex settings to your existing `postgresql` block.
Set `migrationDirectory` to the folder containing your `.cjs` files.

```js
postgresql: {
  migrationDirectory: "database/migrations",
  migrationTool: {
    kind: "knex",
    version: "3.3.0",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/knex",
    driverPackageDirectory: "node_modules/pg",
  },
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

**On Core 2.12.0 and later**, setup drafts the settings above through
[automatic detection](configuration.md#migration-tool-detection) when the supported
versions are installed. Verify the paths and versions before running.

While it reviews your project, Rehearsal doesn't load your `knexfile`, your modules or
your `.env` files. Review every line marked `CHECK`, especially the test command.

Check that your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with the migration's file name, with or without `.cjs`. Pick the
newest migration your real database already has; every later one becomes a migration
you'll rehearse.

The draft runs Knex in the same isolated worker a rehearsal uses, against a throwaway
PostgreSQL container that only your computer can reach. It adds made-up rows to your
tables and removes everything it started. Knex's own tables never become sample rows.
Review the sample rows and the privacy policy it shows, then choose **Create the
baseline**.

As commands:

```bash
npx @rehearsal-db/core baseline draft --through=<migration-file-name>
npx @rehearsal-db/core baseline draft --through=<migration-file-name> --write
```

Then run the `baseline create` command it prints.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 5. Run a rehearsal

Add your next migration, then choose **Run a rehearsal** in the guide. Read the list of
migrations it will apply and confirm. Rehearsal resets its private database to your
baseline, runs `knex.migrate.latest()` in the isolated worker and then runs your tests.

Knex applies all waiting migrations in one transaction and rolls them all back when one
fails. So if a migration fails, the result line doesn't name a file. Rehearsal keeps the
private database as it was and won't continue on its own. Once you've fixed the
migration, `npx @rehearsal-db/core reset` restores it from your baseline so you can run
again.

## How the worker keeps things contained

The worker has no network, read-only files, a non-root user, 256 MiB of memory, one CPU
and a database role without administrator rights. Migrations that need administrator
rights won't work, and there's no fallback that grants them. Your test command is
different: it runs as an ordinary command in your project.

## Good to know

- Knex doesn't record checksums of the files it applied. A baseline locks today's
  migration files, so it can't prove which code ran in the past.
- Later migrations may only add files after the ones in your baseline.
- Not included: `down` migrations, automatic unlocking or repair, and risky-SQL warnings
  for JavaScript.
- Tested on PostgreSQL 17 and Ubuntu 24.04 x64.
- On MySQL and MariaDB a failed migration isn't rolled back, setup needs
  `--target=mysql` or `--target=mariadb`, and baselines work differently.
  [Knex migrations on MySQL and MariaDB](mysql.md#knex-migrations) lists what changes.
- The [GitHub Action](ci.md) rehearses Knex pull requests from Core 2.11.0. Pull the
  worker image in your workflow before the Rehearsal step.

## Official documentation

- [Knex migrations](https://knexjs.org/guide/migrations.html)

## Rehearsal reference

- [Knex configuration, isolation and limits](configuration.md#native-knex-migrations)
- [Knex baseline format](baselines.md#native-knex-format)
- [Draft the first baseline](baselines.md#draft-the-first-baseline)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Rehearse every pull request](ci.md)** — The GitHub Action runs this same rehearsal in CI.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
