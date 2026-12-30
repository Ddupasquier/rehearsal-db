# Test TypeORM migrations before you deploy

This walkthrough is for projects that use TypeORM migrations with PostgreSQL and the
`pg` driver. TypeORM migrations are classes your build compiles to JavaScript, so
Rehearsal runs the built files with TypeORM's own `runMigrations()` inside a locked-down
Docker container that can reach only Rehearsal's private PostgreSQL database. Rehearsal
loads safe sample data into that database first, then runs your tests.

TypeORM support needs Core 2.18.0 or later.

Using TypeORM with MySQL or MariaDB and the `mysql2` driver? The same worker runs your
migrations there from Core 2.21.0, with different setup steps:
see [TypeORM migrations on MySQL and MariaDB](mysql.md#typeorm-migrations).

## A failure an empty database hides

Say a migration makes an existing column required:

```ts
export class RequireEmail1714000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" ALTER COLUMN "email" SET NOT NULL`,
    );
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user" ALTER COLUMN "email" DROP NOT NULL`,
    );
  }
}
```

`typeorm migration:run` passes on an empty database and on test users who all have an
email. In production some older accounts never had one, and PostgreSQL stops the
migration:

```text
ERROR:  23502: column "email" of relation "user" contains null values
```

Rehearsal runs the migration against rows like the ones you really have, so the missing
values are caught on your computer.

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

  The second is the exact Node.js image the isolated worker uses. Knex uses the same
  one.

- **These exact packages installed in your project**: `typeorm` 1.1.4 or 0.3.31, and
  `pg` 8.23.1. npm, pnpm, Bun and Yarn installs work, except Yarn Plug'n'Play; see
  [package managers](configuration.md#package-managers).
- **Your migrations built to JavaScript.** Rehearsal runs the compiled files, such as
  `dist/migrations`, and never loads `.ts` files. Keep the names TypeORM gives them: the
  file starts with the 13-digit timestamp that ends the class name, so
  `1714000000000-RequireEmail.ts` with class `RequireEmail1714000000000` builds to
  `1714000000000-RequireEmail.js`. One migration class per file. Source maps and
  declaration files beside them are fine, and so are support files in subfolders.
- **Migrations that import only `typeorm` and files in their own folder.** A migration
  that imports your entities, another package or code elsewhere in your project is
  refused before it runs.
- **TypeORM's default history table**, `public.migrations`.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Build your migrations

Run your project's build, for example `npx tsc`, and check that the migrations folder
holds `.js` files. Build again whenever you add or change a migration: Rehearsal runs
what the build wrote, not your sources.

## 3. Create your settings file

Install your project's dependencies, then open Rehearsal's guide.

```bash
npx @rehearsal-db/core
```

Choose **Set the stage**, review the proposed `rehearsal.config.mjs` and confirm to
create it. When TypeORM 1.1.4 or 0.3.31 and pg 8.23.1 are installed and your build has
written the migrations, setup finds the built folder and adds the settings below for you
through [automatic detection](configuration.md#migration-tool-detection). If it finds
only `.ts` migrations, or another TypeORM or pg version, it leaves `migrationTool`
commented out with a `CHECK` note that says what to change.

To add them yourself, set `runtime.target` to `"postgresql"` and add the TypeORM
settings to its `postgresql` block. Set `migrationDirectory` to the folder holding your
built migrations, and `version` to the TypeORM release you have installed.

```js
postgresql: {
  migrationDirectory: "dist/migrations",
  migrationTool: {
    kind: "typeorm",
    version: "1.1.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/pg",
  },
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
```

Verify the paths and versions before running. Rehearsal doesn't load your data source
file, `ormconfig`, your entities or your `.env` files, while it reviews your project or
later: it builds its own connection to the private database. Review every line marked
`CHECK`, especially the test command.

Check that your tests use local settings. Your framework may
[load its own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## 4. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

In the guide, choose **Draft a first baseline**. It asks which migration the baseline
already includes. Answer with the built file's name, with or without `.js`, such as
`1714000000000-RequireEmail`. Pick the newest migration your real database already has;
every later one becomes a migration you'll rehearse.

The draft runs TypeORM in the same isolated worker a rehearsal uses, against a throwaway
PostgreSQL container that only your computer can reach. It adds made-up rows to your
tables and removes everything it started. TypeORM's `migrations` table never becomes
sample rows. Review the sample rows and the privacy policy it shows, then choose
**Create the baseline**.

As commands:

```bash
npx @rehearsal-db/core baseline draft --through=<built-migration-file-name>
npx @rehearsal-db/core baseline draft --through=<built-migration-file-name> --write
```

Then run the `baseline create` command it prints. To start from your own sanitized rows
and TypeORM's real `public.migrations` history instead, see
[create a baseline](baselines.md#create-a-baseline).

## 5. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix.

## 6. Run a rehearsal

Add your next migration and build, then choose **Run a rehearsal** in the guide. Read the
list of migrations it will apply and confirm. Rehearsal resets its private database to
your baseline, runs TypeORM's `runMigrations()` in the isolated worker and then runs
your tests.

TypeORM applies all waiting migrations in one transaction and rolls them all back when
one fails. So if a migration fails, the result line doesn't name a file. Rehearsal keeps
the private database as it was and won't continue on its own. Once you've fixed the
migration and built again, `npx @rehearsal-db/core reset` restores it from your baseline
so you can run again.

## How the worker keeps things contained

The worker has no network, read-only files, a non-root user, 256 MiB of memory, one CPU
and a database role without administrator rights. Migrations that need administrator
rights won't work, and there's no fallback that grants them. Your test command is
different: it runs as an ordinary command in your project.

## Good to know

- TypeORM doesn't record checksums of the files it applied. A baseline locks today's
  built files, so it can't prove which code ran in the past.
- Later migrations need newer timestamps than the newest one in your baseline. TypeORM
  would run an older one out of order; Rehearsal refuses instead.
- All waiting migrations run in one transaction. A migration that sets its own
  `transaction` property is refused.
- Not included: `migration:revert`, a custom history table or schema, entity
  `synchronize`, and risky-SQL warnings for JavaScript.
- On MySQL and MariaDB a failed migration isn't rolled back, setup needs
  `--target=mysql` or `--target=mariadb`, and baselines work differently.
  [TypeORM migrations on MySQL and MariaDB](mysql.md#typeorm-migrations) lists what
  changes.
- The VS Code dashboard doesn't show TypeORM migrations yet, and the
  [GitHub Action](ci.md) isn't qualified for them. Use the terminal guide or the commands
  above.

## Official documentation

- [How TypeORM migrations work](https://typeorm.io/docs/migrations/why/)
- [Executing and reverting migrations](https://typeorm.io/docs/migrations/executing/)

## Rehearsal reference

- [TypeORM configuration, loading and limits](configuration.md#native-typeorm-migrations)
- [TypeORM baseline format](baselines.md#native-typeorm-format)
- [Create a baseline](baselines.md#create-a-baseline)

## Where to next?

- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private database.
