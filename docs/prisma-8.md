# Test Prisma 8 RC migrations before you deploy

This walkthrough is for projects trying the Prisma 8 release candidate,
**8.0.0-rc.25**, with PostgreSQL. Prisma 8 compiles migrations into a graph instead of
timestamped SQL files, so Rehearsal treats it separately from Prisma 7. Rehearsal starts
a private PostgreSQL database in Docker on your computer, loads safe sample data, applies
your new migrations with Prisma's own tooling and runs your tests.

Using Prisma Migrate 7.10.1? See [Prisma 7](prisma-7.md). Rehearsal never converts a
Prisma 7 history into a Prisma 8 one.

This support is narrow on purpose: one exact release candidate, migrations in a single
straight line, tested on Ubuntu. Check [what's supported](#supported-scope) before you
start.

## A failure a fresh database hides

Say `Member` already has a `teamId` column and you turn it into a relation to `Team`, so
the migration adds a foreign key named `Member_teamId_fkey`. With development data, every
member points at a team that exists and the migration applies. Production still has
members of a team that was deleted long ago, and PostgreSQL refuses the foreign key:

```text
ERROR:  23503: insert or update on table "Member" violates foreign key constraint "Member_teamId_fkey"
DETAIL:  Key (teamId)=(7) is not present in table "Team".
```

Rehearsal applies the compiled migration to rows like the ones you really have, so
orphaned rows are found before the release.

## What you need

- **Node.js 22.18 or later, 24.11 or later, or 26.**
- **Docker**, or another Docker-compatible app, running. `docker info` should finish
  without an error.
- **The PostgreSQL 17 image**, downloaded once. Rehearsal never downloads images itself:

  ```bash
  docker pull postgres:17-alpine
  ```

- **These exact packages installed in your project**: `@prisma/orm-toolchain` and
  `@prisma/orm-postgres`, both at `8.0.0-rc.25`. The Prisma command-line wrapper has its
  own version number. npm, pnpm, Bun and Yarn installs work, except Yarn Plug'n'Play;
  see [package managers](configuration.md#package-managers). Rehearsal never downloads
  them for you.
- **Compiled migrations.** A `migrations` folder holding `app/<name>/migration.json`,
  `ops.json` and `snapshots/<storage-hash>/contract.json`, plus your compiled contract,
  for example `src/prisma/contract.json`. Compile your contracts and review each
  migration with Prisma first.
- **Lowercase table and column names in the database.** Map Prisma model names to
  lowercase storage names.
- **Core 2.4.0 or later**, and Starter 0.1.31 or later if you use VS Code. Drafting sample
  data needs Core 2.11.0 or later.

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
Prisma 8 settings to your existing `postgresql` block.
Set `contractFile` to your compiled contract, such as `src/prisma/contract.json`
or `prisma/contract.json`.

```js
postgresql: {
  migrationDirectory: "migrations",
  migrationTool: {
    kind: "prisma8",
    ormVersion: "8.0.0-rc.25",
    packageDirectory: "node_modules/@prisma/orm-toolchain",
    postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
    contractFile: "src/prisma/contract.json",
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

Rehearsal doesn't load `prisma.config.ts` or run `migration.ts`.
Review every line marked `CHECK`, especially the test command.

Check that your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

A Prisma 8 baseline holds your whole migration graph. So in the guide, choose **Draft a
first baseline** and answer its question with your **newest** migration folder.

The draft runs Prisma 8's own tooling in Rehearsal's isolated runner, against a
throwaway PostgreSQL container that only your computer can reach. It adds made-up rows to
your tables and removes everything it started. Prisma's own tables never become sample
rows. Review the sample rows and the privacy policy it shows, then choose **Create the
baseline**.

As commands, with your newest migration folder:

```bash
npx @rehearsal-db/core baseline draft --through=<newest-migration-folder>
npx @rehearsal-db/core baseline draft --through=<newest-migration-folder> --write
```

Then run the `baseline create` command it prints.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 5. Rehearse your next migration

Because the baseline holds every existing migration, you rehearse the ones you add after
it. Create and compile your next migration with Prisma, then choose **Run a rehearsal**
in the guide. Read the list and confirm. Rehearsal rebuilds the baseline graph in its
private database, loads the sample rows, applies the new part of the graph and runs your
tests.

If a migration fails, the result line doesn't name a file: Prisma applies the migrations
itself, and Rehearsal holds back its output. Rehearsal keeps the private database as it
was and won't continue on its own. Once you've fixed the migration,
`npx @rehearsal-db/core reset` restores it from your baseline so you can run again.

## Supported scope

- One connected, straight-line migration graph that starts from an empty database and
  uses the default policies.
- Not supported: branches, cycles, disconnected history, extension spaces, invariant
  routes, migrations with no operations, policy changes and any other Prisma version.
  Rehearsal refuses these before it applies anything.
- No risky-SQL warnings, impact measurements or jumps to source for compiled graphs.
- No preparation from a copy of real data, and no Supabase Storage.
- The [GitHub Action](ci.md) can't rehearse a pull request that adds a Prisma 8
  migration, because the baseline must hold the whole graph.
- Tested on PostgreSQL 17, Ubuntu 24.04 x64 and Node.js 24, with VS Code 1.143.0 for the
  extension. macOS, native Windows and WSL 2 aren't tested for Prisma 8.

## Official documentation

- [Prisma documentation](https://www.prisma.io/docs)
- [`@prisma/orm-toolchain` 8.0.0-rc.25 on npm](https://www.npmjs.com/package/@prisma/orm-toolchain/v/8.0.0-rc.25)
- [`@prisma/orm-postgres` 8.0.0-rc.25 on npm](https://www.npmjs.com/package/@prisma/orm-postgres/v/8.0.0-rc.25)

## Rehearsal reference

- [Prisma 8 configuration and limits](configuration.md#native-prisma-8-migrations)
- [Prisma 8 baseline format](baselines.md#native-prisma-8-baseline-format)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column in your sample data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
- **[Fix a problem](troubleshooting.md)** — Clear fixes for common setup and runtime problems.
