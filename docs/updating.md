# Releases and updates

The CLI and VS Code extension update separately. Their version numbers do not need to
match. Updating a package does not run migrations or reset your database.

## What changed?

Read the [CLI release notes](https://github.com/Ddupasquier/rehearsal-db/releases) or
[extension release notes](https://github.com/Ddupasquier/rehearsal-vscode/releases)
for the version you plan to install. Each component has its own release history.

### Core 2.22.1

Core 2.22.1 is a fix release. A `baseline draft` for a config other than the default,
such as a [dependent database's](configuration.md#dependent-databases), writes its
records and ledger to a folder named after the config file, and the `baseline create`
command it prints names that config; see
[Drafts for another config](baselines.md#drafts-for-another-config). The default config
keeps its paths, and files an earlier draft wrote stay where they are. `status --json`
reports `verifiedRuntimeAvailable: false` and the new `migrationFailureKept: true` while
a migration tool's failed run keeps its volume for review; see the
[machine-readable contract](commands.md#machine-readable-contract). With `--json`,
`result explain`, `doctor explain` and `candidates review` show `apiKeyPresent`,
`inputTokens` and `outputTokens` instead of `[REDACTED]`. Existing configuration and
baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.22.0

Core 2.22.0 lets `setup --target=mysql` or `--target=mariadb` write the Knex and TypeORM
settings, as setup does for PostgreSQL. When `package.json` lists `knex` or `typeorm`,
the draft gets `migrationTool` with mysql2 3.25.0 and a `migrationDirectory` pointing at
the `.cjs` Knex migrations or the built TypeORM migrations. They are active only when the
supported versions are installed; otherwise `migrationTool` stays commented out with a
`CHECK` note that says what to change. With more than one of Knex, TypeORM and Prisma or
Drizzle files, setup writes none of their settings and names them all. See
[Knex migrations](mysql.md#knex-migrations) and
[TypeORM migrations](mysql.md#typeorm-migrations). The setup summary for MySQL and
MariaDB now reports only the settings setup writes. Existing configuration and baselines
keep working; setup never rewrites a configuration that exists. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.21.0

Core 2.21.0 rehearses migration tools on MySQL 8.4 and MariaDB 11.8. For Prisma Migrate
and Drizzle Kit files, set `migrationFormat: { kind: "prisma" }` or `{ kind: "drizzle" }`
in the `mysql` or `mariadb` block, or let `setup --target=mysql` or `--target=mariadb`
write it: Rehearsal applies their SQL itself and writes each tool's own history rows.
For Knex 3.3.0 and TypeORM 1.1.4 or 0.3.31, each with mysql2 3.25.0, add a
`migrationTool` block yourself: the tool's own runner applies the migrations in the
isolated Docker worker, signed in as an account that holds rights on the sandbox's one
database only. Their baselines use formats 10 and 11, which Core 2.20.0 and older
refuse, and `baseline draft` doesn't work on these engines yet; see the
[MySQL walkthrough](mysql.md#prisma-and-drizzle-migrations). On SQLite,
`migrationFormat: { kind: "drizzle", driver: "better-sqlite3" }` keeps foreign keys on
while Drizzle files run, as that driver does; without `driver`, nothing changes. See
[Drizzle](drizzle.md#sqlite-projects). A migration file still running when its 120-second
budget ends is now reported as that file's failure, by name. `run` exits 6 for it where
it exited 9 before, so update a script that reads that exit code; see
[Troubleshooting](troubleshooting.md#a-migration-ran-past-its-120-second-budget). Existing
configuration and baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.20.0

Core 2.20.0 adds two databases: MySQL 8.4 LTS and MariaDB 11.8 LTS, each with plain SQL
migrations. Set `runtime.target` to `mysql` or `mariadb` with a matching block, or run
`setup --target=mysql` or `setup --target=mariadb`; Rehearsal never infers either from a
project's files. Each runs in one disposable container from the official image pinned by
digest, which Rehearsal never pulls, so pull it by digest first as the walkthrough shows.
Their baselines use format 9, which Core 2.19.0 and older refuse, and each target refuses
the other's baselines. Migration tools on MySQL and MariaDB, `baseline draft`, source
preparation and runtime policies aren't supported yet; see the [MySQL
walkthrough](mysql.md) and [MariaDB](mysql.md#mariadb). On every container target, Ctrl-C
during `reset`, `run` or `migrate` is now reported as a cancellation, not an internal
failure. Nothing changes for existing PostgreSQL, Supabase and SQLite projects. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.19.0

Core 2.19.0 rehearses three more kinds of SQLite migrations: Cloudflare D1 folders that
`wrangler d1 migrations apply` runs, Drizzle Kit folders and Prisma Migrate 7 folders.
Rehearsal applies each tool's SQL itself in the SQLite sandbox and writes the tool's own
history rows, `d1_migrations`, `__drizzle_migrations` or `_prisma_migrations`, so once a
rehearsal passes the real tool finds nothing left to apply. It never runs wrangler,
Drizzle or Prisma and never contacts Cloudflare or a remote libSQL database. `setup` and
`init` recognize a wrangler configuration with `d1_databases`, a `drizzle.config.*` with
the `sqlite` or `turso` dialect and a Prisma schema with the `sqlite` provider; see the
[D1 walkthrough](d1.md), [Drizzle](drizzle.md#sqlite-projects) and
[Prisma 7](prisma-7.md#sqlite-projects). Core 2.18.0 and older refuse these
`migrationFormat` kinds. Nothing changes for projects that do not set them. Existing
configuration and baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.18.0

Core 2.18.0 rehearses TypeORM 1.1.4 and 0.3.31 migrations on PostgreSQL, with pg 8.23.1.
Rehearsal runs your build's compiled JavaScript migrations with TypeORM's own runner, in
the same isolated Docker worker Knex uses, and reads no data source file, `ormconfig` or
`.env`. All waiting migrations run in one transaction, and TypeORM's `migrations` table
is checked against the files. `setup` finds the built migrations folder and proposes the
settings, and `baseline draft` drafts a first baseline; see the
[TypeORM walkthrough](typeorm.md). Baselines that record TypeORM history use format 8,
which Core 2.17.0 and older refuse. Nothing changes for projects that do not use
TypeORM. Existing configuration and baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.17.0

Core 2.17.0 rehearses migrations written for dbmate, golang-migrate and Flyway. Rehearsal
applies their SQL itself, without running the tool, and writes the tool's own history
rows, which the real tool then reads as its own. dbmate and Flyway work with PostgreSQL
and SQLite, and golang-migrate with PostgreSQL. `setup` recognizes their folders and
drafts `migrationFormat`; see
[migration format detection](configuration.md#migration-format-detection) and the
[dbmate](dbmate.md), [golang-migrate](golang-migrate.md) and [Flyway](flyway.md)
walkthroughs. After a passing `run`, `candidates` and `status` now agree on which files
are already applied, and a failed migration's output states its cause once. Nothing
changes for projects that do not set `migrationFormat`. Existing configuration and
baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.16.0

Core 2.16.0 adds three optional ways to work with accounts in a local Supabase sandbox.
A project can declare made-up test accounts in the runtime policy, and every restore and
reset creates them with a generated password; see
[test accounts](runtime-policies.md#test-accounts). `identity sign-in` lets you sign in
as a copied account through your app's email and password form, without a provider; see
[sign in as a copied account](commands.md#sign-in-as-a-copied-account). `identity draft`
writes a first version of the identity policy from the sandbox for you to review; see
[draft the identity policy](commands.md#draft-the-identity-policy). Nothing changes for
projects that do not use them. Existing configuration and baselines keep working. Check
the [published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.15.0

Core 2.15.0 adds `doctor explain`, an optional command that asks Claude what the failed
`doctor` checks mean for your database, migration tool and package manager, using your
own Anthropic API key. `result explain` now also explains a result that failed without
naming a migration file, such as a refusal or a failed proof; before, it reported
nothing to explain. Both print the exact text first and send it only with
`--confirm-explain=<digest>`. Nothing changes for projects that do not use them; see
[explaining doctor findings](commands.md#explaining-doctor-findings). Existing
configuration and baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.14.0

Core 2.14.0 adds two optional commands that ask Claude for help, using your own
Anthropic API key. `result explain` asks why the migration in the latest saved result
failed; see [explaining a failed migration](commands.md#explaining-a-failed-migration).
`candidates review` asks for the production risks in the pending migrations that a
rehearsal cannot show; see
[production-risk review with Claude](commands.md#production-risk-review-with-claude).
Each first prints the exact text it would send and sends nothing; repeating it with its
`--confirm-explain=<digest>` or `--confirm-review=<digest>` and `ANTHROPIC_API_KEY` set
sends that text once. No other command sends project content anywhere.

One thing changes for every project on Supabase or PostgreSQL: when a migration fails,
Rehearsal now keeps the database's first error line in an owner-only file beside the
saved result, `.rehearsal/results/<result>-database-error.json`, so `result explain`
can show it. The line is not printed without `--debug`, is not in any `--json` output
and leaves your machine only through a request you confirm. Existing configuration and
baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.13.1

Core 2.13.1 fixes SQLite migrations that add a column to a `STRICT` table, or add a
column with a `CHECK` constraint. Earlier releases refused them with "Rehearsal does not
run this kind of statement" in `run`, `migrate` and `baseline draft`. Nothing else
changes, and existing configuration and baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.13.0

Core 2.13.0 runs Prisma 7, Prisma 8, Drizzle and Knex from pnpm's default linked
installs, Bun's linked workspace installs and Yarn's `nodeLinker: pnpm`, so a pnpm
project no longer needs `node-linker=hoisted`. Yarn Plug'n'Play, and missing packages
such as the peer dependencies Yarn leaves out for Prisma, are refused with the fix to
apply; see [package managers](configuration.md#package-managers). `doctor` adds a
**Migration tool install** check that runs the same install checks as a run, so a project
`doctor` used to call READY may now name something to fix first. Setup, `discover` and
`doctor` recognise Bun projects instead of reporting them as npm. Installs without links
keep the toolchain fingerprint they had, so existing configuration and baselines keep
working. Check the [published snapshot](capabilities.md#published-release-snapshot)
before installing.

### Core 2.12.0

Core 2.12.0 recognises Prisma 7, Prisma 8, Drizzle and Knex when `setup`, `init` or the
guide drafts a new configuration. When exactly one tool is found and its packages are
installed at the supported versions, the draft includes its `postgresql.migrationTool`
settings and migration folder; otherwise they stay commented out with a CHECK note.
A project with one of these tools and a stray SQLite file now gets a PostgreSQL draft.
`discover --json` adds a `database.<tool>.packages` item with installed versions and,
when one tool is ready, a `postgresql.migrationTool` suggestion in place of its
decision. Existing configuration and baselines keep working; setup never rewrites a
configuration that exists. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.11.0

Core 2.11.0 drafts first baselines for Prisma Migrate 7, Prisma 8, Drizzle and
Knex projects too, and a failed migration names its file, where the tool failed and its
place in the run. A failed Drizzle Kit, Prisma Migrate or Prisma 8 migration now exits
with code 6, a candidate migration failure, or 4 when the baseline's own migrations fail
to replay; it used to exit with code 3. A failed Knex migration exits the same way; it
used to exit with code 10. `cleanup.retainBaselineGenerations` now defaults
to 1, so cleanup keeps only the active baseline generation unless you set it.
Configurations written by earlier `setup` versions set 2 and keep it. In a SQLite
project that leaves it unset, a sandbox built before the update is reported out of date
once, and `run` or `reset` rebuilds it. The GitHub Action rehearses pull requests that
add Drizzle or Knex migrations. Existing configuration and baselines keep working. Check
the [published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.10.0

Core 2.10.0 adds Knex 3.3.0 migrations on PostgreSQL, opt-in through
`postgresql.migrationTool: { kind: "knex", ... }`; migration JavaScript runs only in an
isolated Linux worker. `baseline draft --through=<migration>` drafts a first baseline
for SQLite, plain-SQL PostgreSQL and Supabase projects without opening your database,
and `setup` and the guide offer it. Supabase startup failures now name low engine
memory, unhealthy services and container exits. Existing configuration and baselines
keep working. Check the [published snapshot](capabilities.md#published-release-snapshot)
before installing.

### Core 2.9.0

Core 2.9.0 no longer runs an install script. npm 12, pnpm 10 and Bun block
install scripts by default, and npm 12 warned that it had blocked Rehearsal's. After
installing, run `npx @rehearsal-db/core setup` to preview the first-run files and
`setup --write` to create them. Without `--target`, `setup` now picks the database the
way `init` and the guide do, so a PostgreSQL project gets PostgreSQL files. Existing
configuration and baselines keep working. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.8.1

Core 2.8.1 fixes `doctor` for pnpm and Yarn projects. Setup already wrote
`pnpm` or `yarn` commands for them, but doctor failed its package-manager check. It now
passes when that command is on `PATH`, and otherwise names the lockfile and the missing
command. Nothing else changes, and existing configuration and baselines keep working.
Check the [published snapshot](capabilities.md#published-release-snapshot) before
installing.

### Core 2.8.0

Core 2.8.0 adds a [GitHub Action](ci.md) that rehearses a pull request's
pending migrations on a GitHub-hosted runner, and `rehearsal setup --target=sqlite`;
`setup`, `init` and the guide now recognize SQLite, Prisma and Drizzle projects.
Failures say what to fix: a failed run lists its progress and saves the proof's
masked output privately, SQLite failures name the file, statement or constraint, a
missing `docker` command is told apart from a stopped engine, and a mistyped command
suggests the closest one. Existing configuration and baselines keep working.

If a script checks exit codes, review the [changelog](https://github.com/Ddupasquier/rehearsal-db/blob/main/CHANGELOG.md)
first. Failures that were reported as `internal_failure` (exit 10) or under the wrong
category now use their documented ones: for example, another running operation is
`operation_in_progress` (exit 11), a failed SQLite migration exits 6 instead of 7,
and container-only commands on a SQLite project exit 2. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

### Core 2.7.0

Core 2.7.0 adds [`rehearsal try`](commands.md#try-a-sample-rehearsal), a complete
first rehearsal on bundled sample data, and ends each `run`, `verify` and `reset` with a
one-line result that `rehearsal result` shows again. SQLite rehearsals also run on
SQLite 3.54.1, which newer Node.js 24 and 26 releases and VS Code 1.149 bundle, and
SQLite table renames, `DROP COLUMN` and large rowids now work. Rehearsal adds a
`.rehearsal/.gitignore` so its data copies stay out of Git. Existing configuration and
baselines keep working. Check the [published snapshot](capabilities.md#published-release-snapshot)
before installing.

### Core 2.6.0

Core 2.6.0 adds [command requirements and recorded receipt inspection](commands.md#command-capabilities-and-recorded-receipts)
without needing a running engine. It changes no existing configuration or baseline
format and grants no additional runtime or platform support. Check the
[published snapshot](capabilities.md#published-release-snapshot) before installing.

## Is my environment supported?

Check [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
and your [migration profile](configuration.md) before upgrading. Windows database work
uses the [WSL 2 Linux-workspace preview](getting-started.md#windows-use-a-wsl-2-linux-workspace).
SQLite and native ORM integrations have narrower requirements than general platform support.

## How do I update?

### VS Code extension

Open **Extensions**, find the Rehearsal extension (`rehearsal-db.rehearsal-db`), and choose
**Update** when available. Save your work and reload only when you are ready, if VS Code
asks. For a direct download, follow the [verified VSIX instructions](vscode.md#direct-github-installation).

Prefer automatic updates? Open **Rehearsal: Check for Updates** and save the extension
and/or CLI options you want. They are independent, initially off, and can be disabled
later. An unavailable network, busy project or incompatible update may defer installation.
See [automatic updates](vscode.md#optional-automatic-updates) for consent and privacy details.

Using the legacy preview through 0.1.18? Follow the [one-time identity migration](vscode.md#move-from-a-preview-through-0118)
instead of installing both extension identities together.

### Project CLI package

Finish active Rehearsal commands first. Read the [release notes](https://github.com/Ddupasquier/rehearsal-db/releases),
then use your project's existing package manager and dependency location. For an npm
project that keeps Rehearsal in development dependencies, update to the reviewed 2.22.0
release from the official registry:

```bash
npm install --save-dev --save-exact @rehearsal-db/core@2.22.0
npx --no-install @rehearsal-db/core --version
```

Review the package and lockfile changes before the next Rehearsal command.
The [capability catalog](capabilities.md) records current published versions and profiles,
including Prisma Migrate 7 and the separate Prisma 8 RC integration. Use release notes
for version-specific changes and baseline-format compatibility before rolling back.

The CLI guide offers optional npm release checks. **Not now** makes no network request;
**Check once** checks now, and **Check and remind me daily** checks when opening the
guide, never in the background. Use **Check for updates** to change the choice or disable
reminders. `REHEARSAL_UPDATE_CHECK=off` suppresses checks and prompts for a session.
From Core 2.5.0, ordinary interactive commands also make a brief release check and show newer-version
notices with release links. Verified compatible npm installations get an exact update
command; other installations link to manual guidance. These checks respect disabled
reminders and skipped releases and never install anything. JSON, CI, pipes, help/version
and shutdown commands never check; the Core 2.6 capability query also stays network-free.
Unavailable update metadata does not block local work. Finish
active commands before updating; the guide exits before you install.

### Moving from core 1.x to 2.0

Version 2.0 changes omitted lifecycle settings: database targets stop after a run
or application exit, while their data volumes and reconstruction receipts remain.
Explicit lifecycle choices keep their behavior. This is a breaking upgrade and
requires deliberate review; compatible automatic updates do not cross this boundary.

If an actively owned hands-on workflow needs the previous behavior, add these
settings to your existing configuration before the next run:

```js
lifecycle: {
  run: "keep-until-stop",
  open: "keep-until-stop",
},
```

Stopping project targets does not shut down a shared VM. The separate reviewed
VM shutdown control identifies affected workloads and has its own capability and
confirmation requirements. Keep databases, volumes, keys, baselines and recovery
files when upgrading; no reset or discard is required.

## Breaking changes or known limitations?

Check the target release notes before upgrading. Breaking upgrades, the move from a
0.x preview to stable core, and local source/tarball installations need deliberate
review rather than an automatic switch. See the [compatibility promise](stability.md#what-becomes-a-compatibility-promise)
or [troubleshooting](troubleshooting.md) when an update is refused.

Do not delete keys, baselines or sandbox data to update. Updating does not authorize
production access or make an unsupported database or platform supported. Keep the
[data-safety boundaries](security-model.md) and explicit reset/discard warnings in
force; a successful rehearsal is not a guarantee that deployment is safe.

## Where can I verify the package's origin?

Use the official [npm package](https://www.npmjs.com/package/@rehearsal-db/core),
[VS Code Marketplace listing](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db)
or linked GitHub releases. npm provenance links the CLI package to its public release
source and build. For a direct VSIX download, follow the [SHA-256 verification steps](vscode.md#direct-github-installation).
Origin verification does not replace reviewing a release's compatibility or safety limits.
