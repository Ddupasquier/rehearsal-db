# Drizzle

This walkthrough is for projects that use Drizzle Kit migrations with PostgreSQL and the
`pg` driver. Rehearsal starts a private PostgreSQL database in Docker on your computer,
loads safe sample data into it, applies your new migrations with Drizzle Kit's own
`migrate` and runs your tests. Your real database is never involved.

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **These exact packages installed in your project**, as ordinary files inside the
  project: `drizzle-kit` 0.31.11, `drizzle-orm` 0.45.4 and `pg` 8.23.1. The `esbuild`
  that Drizzle Kit uses must be a 0.25 release, 0.25.4 or later. Symlinked package
  layouts aren't supported.
- **No other PostgreSQL client that Drizzle Kit could pick up.** If Drizzle Kit can find
  `postgres`, `@vercel/postgres` or `@neondatabase/serverless`, Rehearsal refuses, so it
  can never quietly use a different client than `pg`.
- **Your migrations folder**, often `drizzle`, with its SQL files and
  `meta/_journal.json`, and Drizzle's default history table,
  `drizzle.__drizzle_migrations`.
- **Core 2.2 or later**, and Starter 0.1.27 or later if you use VS Code. Drafting sample
  data and the GitHub Action need Core 2.11.0 or later.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Create your settings file

Install your project's dependencies first, so Rehearsal can see which versions you have.
Then open Rehearsal's guide:

```bash
npx @rehearsal-db/core
```

Choose **Set the stage**. It drafts `rehearsal.config.mjs` and shows it before writing
anything.

With Core 2.12.0 or later, setup spots Drizzle and fills in these settings for you when
the versions Rehearsal supports are installed. It takes the migration folder from `out`
in `drizzle.config.*`, or uses `drizzle`. If a version doesn't match, it leaves the
settings commented out, with a `CHECK` note that says what to install. On older versions
of Core, add them yourself.

Either way, the `postgresql` part should end up like this, with `runtime.target` set to
`"postgresql"`:

```js
postgresql: {
  migrationDirectory: "drizzle",
  migrationTool: {
    kind: "drizzle",
    kitVersion: "0.31.11",
    ormVersion: "0.45.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/drizzle-kit",
    ormPackageDirectory: "node_modules/drizzle-orm",
    driverPackageDirectory: "node_modules/pg",
  },
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

Setup reads `drizzle.config.*` only as text, to find the database dialect and the `out`
folder; it never runs it. Rehearsal never reads your schema files, generates migrations or
runs `push`. It only runs Drizzle Kit's `migrate`, with a configuration it writes itself,
against its own private database. Review every line marked `CHECK` as well, especially
the command that runs your tests.

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with the journal entry's tag or its SQL file name. Pick the
newest migration your real database already has; every later one becomes a migration
you'll rehearse.

The draft applies each migration's SQL file in a throwaway PostgreSQL container. It never
runs Drizzle Kit. It records the history Drizzle keeps in its own table, adds three
made-up rows to each table and removes everything it started. Review the sample rows and
the privacy policy it shows, then choose **Create the baseline**.

As commands, with your journal tag:

```bash
npx @rehearsal-db/core baseline draft --through=<journal-tag>
npx @rehearsal-db/core baseline draft --through=<journal-tag> --write
```

Then run the `baseline create` command it prints.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 5. Run a rehearsal

Generate your next migration with Drizzle Kit as usual, then choose **Run a rehearsal**
in the guide. Read the list of migrations it will apply and confirm. Rehearsal checks
your installed packages, resets its private database to your baseline, runs Drizzle Kit's
`migrate` there and then runs your tests.

Drizzle Kit applies all waiting migrations in one transaction and rolls them all back
when one fails. So if a migration fails, the result line doesn't name a file. Rehearsal
keeps the private database as it was and won't continue on its own. Once you've fixed the
migration, `npx @rehearsal-db/core reset` restores it from your baseline so you can run
again.

## Good to know

- Later migrations may only add journal entries after the ones in your baseline. A change
  to the journal's formatting asks you to approve again.
- Rehearsal never changes your project files or regenerates history.
- Limits: 10,000 journal entries, 8 MiB per file and 64 MiB in total.
- Not included: statement-level failure details, impact measurements on a live sandbox,
  preparation from a copy of real data, Storage and Client generation.
- Tested on PostgreSQL 17, Ubuntu 24.04 x64 and Node.js 24. Other computers aren't tested
  for the Drizzle part.
- The [GitHub Action](ci.md) rehearses Drizzle pull requests from Core 2.11.0.

## Official documentation

- [Drizzle migrations](https://orm.drizzle.team/docs/migrations)
- [Drizzle Kit overview](https://orm.drizzle.team/docs/kit-overview)

## Rehearsal reference

- [Drizzle configuration and limits](configuration.md#native-drizzle-migrations)
- [Drizzle baseline format](baselines.md#native-drizzle-baseline-format)
- [Draft the first baseline](baselines.md#draft-the-first-baseline)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Rehearse every pull request](ci.md)** — The GitHub Action runs this same rehearsal in CI.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
