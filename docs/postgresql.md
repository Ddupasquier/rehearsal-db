# Test PostgreSQL migrations before you deploy

This walkthrough is for projects that keep their database changes as plain `.sql` files
and run PostgreSQL. Rehearsal starts a private PostgreSQL database in Docker on your
computer, loads safe sample data into it, applies your new migrations and runs your
tests. Core rejects hosted targets. Check that your app and tests also use
[local settings](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

Using a migration tool? Follow the [Prisma 7](prisma-7.md), [Prisma 8](prisma-8.md),
[Drizzle](drizzle.md), [Knex](knex.md), [TypeORM](typeorm.md), [dbmate](dbmate.md),
[golang-migrate](golang-migrate.md) or [Flyway](flyway.md) walkthrough instead. If your
files have `-- migrate:up` and `-- migrate:down` lines, they're dbmate files; pairs of
`.up.sql` and `.down.sql` files are golang-migrate files; files named like
`V20260101000000__name.sql` are Flyway files. On
Supabase? See [Supabase](supabase.md).

## A failure an empty database hides

Say prices were stored as text and a migration converts them to numbers:

```sql
alter table products
  alter column price type numeric(10,2) using price::numeric(10,2);
```

On a database built from your migrations the table is empty, so the change passes. In
production one row holds `call for price`, and PostgreSQL stops the migration:

```text
ERROR:  22P02: invalid input syntax for type numeric: "call for price"
```

Rehearsal runs the migration against rows like the ones you really have, so you find the
odd value before you deploy.

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running on your computer. `docker info`
  should finish without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **Your migrations in one folder**, each named `YYYYMMDDHHMMSS_name.sql`: a 14-digit
  timestamp, an underscore and a name, such as `20260101000000_create-widgets.sql`.
  Names may use letters, digits, underscores and hyphens. Keep other `.sql` files out
  of that folder.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Create your settings file

Open Rehearsal's guide:

```bash
npx @rehearsal-db/core
```

Choose **Set the stage**. It looks at your project, drafts `rehearsal.config.mjs` and
shows the files it will create before it writes anything. Then open the file and check:

- `runtime.target` is `"postgresql"`.
- `postgresql.migrationDirectory` points at your migrations folder.
- Every line marked `CHECK`, especially the commands it found in `package.json`, such as
  the one that runs your tests.

The PostgreSQL part looks like this:

```js
postgresql: {
  migrationDirectory: "database/migrations",
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

Prefer commands? `npx @rehearsal-db/core setup --target=postgresql` previews the same
files, and adding `--write` creates them.

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with the 14-digit version of the newest migration your real
database already has. Every later migration becomes one you'll rehearse.

The draft starts a throwaway PostgreSQL container with no published port, applies your
migrations up to that point, adds three made-up rows to each table and then removes
everything it started. It never connects to your real database. Review the sample rows
and the privacy policy it shows, then choose **Create the baseline**.

The same steps as commands:

```bash
npx @rehearsal-db/core baseline draft --through=20260101000000
npx @rehearsal-db/core baseline draft --through=20260101000000 --write
```

Then run the `baseline create` command it prints. Tables or columns whose names aren't
lowercase are left out of the sample data.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 5. Run a rehearsal

Add or pull in a new migration, then choose **Run a rehearsal** in the guide. It lists
the migrations it will apply. Read the list and confirm. Rehearsal resets its private
database to your baseline, applies those migrations, checks the database and runs your
tests. It ends with one line:

```text
✓ Rehearsed 1 migration · proof passed (npm test) · 2.1s
```

When a migration fails, the line names the file, and the lines above it say where the
database stopped:

```text
✗ 20260201000000_add_status.sql failed · details in .rehearsal/results/20261205T120000Z-run-1a2b3c4d.json
```

Fix the migration and run again. If it's already deployed somewhere, write a new
migration instead. In scripts, `npx @rehearsal-db/core candidates` lists the waiting
migrations and their digest, and `npx @rehearsal-db/core run --confirm-candidates=<digest>`
rehearses exactly that list.

## Good to know

- Rehearsal runs the image without pulling it and makes it reachable only from your own
  computer (`127.0.0.1`). It creates a fresh random password in ignored files only you
  can read.
- It manages only the container and volume it created for this project.
- Each migration file gets up to 120 seconds. One still running then is stopped and the
  run fails. See
  [A migration ran past its 120-second budget](troubleshooting.md#a-migration-ran-past-its-120-second-budget).
- Hosted database addresses and servers you run yourself are refused as rehearsal
  targets.
- Optional warnings flag risky SQL, and read-only impact measurements need PostgreSQL 17
  or later. See [Migration review](commands.md#static-migration-insights).
- Plain PostgreSQL has no Supabase sign-in or file storage. For those, use the
  [Supabase walkthrough](supabase.md).

## Official documentation

- [PostgreSQL 17 documentation](https://www.postgresql.org/docs/17/)
- [The `postgres` Docker image](https://hub.docker.com/_/postgres)
- [Get Docker](https://docs.docker.com/get-started/get-docker/)

## Rehearsal reference

- [Configuration: database runtime](configuration.md#database-runtime)
- [Baselines](baselines.md)
- [Run results](commands.md#run-results)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Rehearse every pull request](ci.md)** — The GitHub Action runs this same rehearsal in CI.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
