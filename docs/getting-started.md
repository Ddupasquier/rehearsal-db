# Getting started

By the end of this page you'll have run your first rehearsal in your own project:
Rehearsal will have applied your newest migrations to a throwaway copy of your database
and run your tests against it. Setup and rehearsals never connect to a hosted database.

Want to see one first? `npx @rehearsal-db/core try` rehearses a sample database that
comes with Rehearsal, with nothing to set up
([how it works](commands.md#try-a-sample-rehearsal)). To practice on a throwaway project,
follow the [hands-on tutorial](tutorial.md).

New words on this page, such as baseline, sandbox and proof, are explained in the
[glossary](glossary.md).

## 1. Check the required tools

You need:

- **Node.js 22, 24 or 26** with npm. Node.js 24 is recommended.
- **For PostgreSQL or Supabase:** Docker, or another Docker-compatible app, running on
  your computer.
- **For Supabase:** the Supabase CLI, at a version listed in
  [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md).

Check them from a terminal:

```bash
node --version
npm --version
docker info
```

`docker info` should print details about your Docker engine rather than an error.

For **PostgreSQL**, download the database image once:

```bash
docker pull postgres:17-alpine
```

Rehearsal doesn't download images during a rehearsal, so this one has to be there
first. (The Supabase CLI downloads its own images the first time it starts.)

These steps cover PostgreSQL and Supabase, including projects whose migrations come from
[Prisma Migrate 7](configuration.md#native-prisma-migrations),
[Prisma 8 RC](configuration.md#native-prisma-8-migrations),
[Drizzle](configuration.md#native-drizzle-migrations) or
[Knex](configuration.md#native-knex-migrations). Each of those has its own requirements
and limits, linked here. SQLite needs no Docker and works a little differently: follow
[SQLite rehearsals](sqlite.md).

### Windows: use a WSL 2 Linux workspace

On Windows, run Rehearsal inside **WSL 2**, Windows' built-in Linux environment, with
Linux versions of Node.js and Docker. Rehearsal can't run databases directly on Windows.

1. Follow Microsoft's [WSL installation guide](https://learn.microsoft.com/en-us/windows/wsl/install)
   to set up a WSL 2 Linux distribution.
2. Keep your project in Linux's own files, such as `/home/your-name/projects/app`, not
   under `/mnt/c` or another Windows drive.
3. Install **Linux** Node.js and npm there, and set up a Docker-compatible Linux engine.
   In the Linux terminal, check:

   ```bash
   node -p "process.platform"
   pwd
   docker info --format '{{.OSType}}'
   ```

   Both platform results should say `linux`, and `pwd` should print a Linux path.

4. For VS Code, install Microsoft's **WSL** extension and run `code .` from your
   project's folder. Check that the window shows the **WSL** indicator, then install
   Rehearsal's extension there.
5. Continue with the next step in that Linux terminal.

WSL support is still a preview. The exact limits are in
[Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location).
Don't use a hosted database to work around a setup problem.

## 2. Install Rehearsal

From the folder that contains your application's `package.json`:

```bash
npm install --save-dev @rehearsal-db/core
```

This adds Rehearsal to your project as a development tool. Always run it by its full
name, `npx @rehearsal-db/core`: a bare `npx rehearsal` can fetch an unrelated npm package
called `rehearsal` when Rehearsal is not installed in that folder.

In a monorepo or workspace, install and run Rehearsal from the application folder that
should own its settings.

## 3. Open the guide

```bash
npx @rehearsal-db/core
```

This opens Rehearsal's guide: a menu in your terminal that checks your project and
offers the next step. It looks something like this:

```text
my-app · Stage 1 of 4
✓ Node.js v24.11.1
✓ PostgreSQL project detected
✓ Migration history detected
○ Rehearsal configuration
○ Verified baseline

What would you like to do?
  › Set the stage
```

The recommended step is always first. Nothing changes until you choose a step and
confirm it, and you can leave at any menu with `Ctrl+Z`. The guide moves through four
stages:

| Stage  | What you're doing                  | Guide steps                                                                     |
| ------ | ---------------------------------- | ------------------------------------------------------------------------------- |
| 1 of 4 | Create the settings file           | **Set the stage**                                                               |
| 2 of 4 | Decide what sample data is safe    | **Draft a first baseline**, or **Prepare the script** and **Review the script** |
| 3 of 4 | Save the sample data as a baseline | **Create the baseline**                                                         |
| 4 of 4 | Rehearse and try your app          | **Run a rehearsal**, **Open the sandbox app**                                   |

The rest of this page follows those steps.

## 4. Create your settings file

Choose **Set the stage**. Rehearsal looks at your project, works out your database and
migrations, and shows you the files it would create:

- `rehearsal.config.mjs`, your project's Rehearsal settings, with comments;
- local runtime files, and entries that keep them out of Git.

Read the preview before confirming. Check:

- the folder your migrations live in;
- the command that starts your app;
- the **proof** command, the tests Rehearsal runs after your migrations. Choose tests
  that cover what your migrations change, such as `npm test`;
- the ports it plans to use;
- anything marked `CHECK`, which Rehearsal couldn't work out on its own.

Confirm to create the files. Rehearsal never replaces a file that already exists.

Without the guide, `npx @rehearsal-db/core setup` shows the same preview and
`npx @rehearsal-db/core setup --write` creates the files.

If your app uses local Google or GitHub sign-in through Supabase, follow
[Supabase authentication](configuration.md#supabase-authentication) to set up its
credential file. Keep credentials out of files you commit.

Already have a settings file in a subfolder? Keep using the path Rehearsal reports, or
follow the [relocation guide](configuration.md#move-an-existing-config-to-the-project-root).

## 5. Prepare your sample data

A **baseline** is the starting point every rehearsal begins from: a set of sample rows,
plus a record of which migrations those rows already include. Once created, it never
changes, so every rehearsal starts from exactly the same data.

Start with made-up sample data, never a raw copy of production. Small and synthetic is
fine; the goal is to include the kinds of rows that could trip a migration up, such as
empty fields or old formats.

### The quick way: let Rehearsal draft it

Choose **Draft a first baseline**. Rehearsal builds sample rows from your migrations.

1. It asks: _Which migration does the baseline already include?_ Usually that's the
   newest migration your real database already has. Every later migration becomes a
   **candidate**, one you'll rehearse.
2. It shows the sample rows, the list of included migrations and the privacy policy it
   drafted. Nothing is written until you approve.
3. Choose **Create the baseline** to save it.

Drafting works for SQLite and Supabase projects, and for PostgreSQL projects using plain
SQL, Prisma Migrate 7, Prisma 8, Drizzle or Knex. Without the guide, `setup` prints the
exact `baseline draft --through=<migration>` command to use; see
[Commands](commands.md#setup-and-baseline).

### Bringing your own sample rows

If you already have safe sample data, a baseline needs:

| Input               | What it is                                                                   |
| ------------------- | ---------------------------------------------------------------------------- |
| Records             | Your sample rows, one JSON object per line (NDJSON)                          |
| Migration ledger    | The list of migrations those rows already include                            |
| Sanitization policy | Your decision for every table and column, such as keep, replace or leave out |
| Storage manifest    | Optional approved Supabase Storage files                                     |

Each record names its table and its row:

```json
{ "table": "widgets", "row": { "id": 1, "name": "Synthetic Widget" } }
```

The guide finds conventional files such as `rehearsal/sanitized-data.ndjson` and
`rehearsal/migration-ledger.json` without printing their values. Then:

1. **Prepare the script** drafts a sanitization policy from your rows.
2. **Review the script** walks you through each table and column so you can decide what
   happens to it. Rehearsal won't continue while any column is undecided.
3. **Create the baseline** checks everything and saves the baseline.

The ledger must match the exact migration files your rows reflect; generate it with your
project's own tooling. [Baselines](baselines.md) explains the formats, and the
[tutorial](tutorial.md) has a complete synthetic example.

## 6. Check that you're ready

When the guide reaches **Stage 4 of 4**, your project is ready to rehearse. You can run
the same check yourself:

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix. Fix it and run it again.
Don't work around a check or add a hosted database address.

## 7. Run your first rehearsal

Choose **Run a rehearsal**. Rehearsal lists the migrations it will apply: the ones newer
than your baseline. Read the list and confirm it.

Rehearsal then loads your baseline into a throwaway local database, applies only the
migrations you confirmed, checks the database and runs your proof. It ends with one line
that says what happened:

```text
✓ Rehearsed 1 migration · proof passed (npm test) · 2.1s
```

or, when something breaks:

```text
✗ 20260201000000_add_status.sql failed · details in .rehearsal/results/20261205T120000Z-run-1a2b3c4d.json
```

A failure here is the point: you found the problem before production did. The lines
above the result say which migration failed and why. If that migration hasn't been
deployed anywhere yet, fix it and run again; if it has, write a new migration instead.
[Run results](commands.md#run-results) and [Troubleshooting](troubleshooting.md) explain
the messages.

By default, Rehearsal then stops the app and database it started, keeping their data
for next time. Your baseline never changes.

Using a copy of real data is a separate, explicitly approved step, described in
[Production-shaped preparation](production-source.md). Never put source database
credentials in your settings file.

## 8. Try your app on the rehearsed database

Choose **Open the sandbox app**, or run:

```bash
npx @rehearsal-db/core open
```

Open the local address it prints and use your app as you normally would. Press `Ctrl+C`
when you're done. Your changes to the database are kept for the next session.

From the guide's **Manage the local runtime** or the command line, you can also:

- **Verify**: check the sandbox again;
- **Reset**: throw away your changes and go back to the baseline;
- **Stop**: stop the database while keeping its data;
- **Discard**: delete this project's throwaway database entirely.

[Runtime lifecycle](runtime-lifecycle.md) covers how long data is kept, cleaning up disk
space and recovering from an interruption.

## Run Rehearsal from scripts and CI

Scripts and CI can run each step directly:

```bash
npx @rehearsal-db/core setup --target=postgresql --write
npx @rehearsal-db/core doctor
npx @rehearsal-db/core candidates
npx @rehearsal-db/core run --confirm-candidates=PASTE_DIGEST_HERE
```

Use `--target=supabase` for Supabase. `candidates` prints the digest, a fingerprint of
the exact migrations, that `run` needs as confirmation. See [CLI commands](commands.md)
and [Rehearse in CI](ci.md).

## If setup or an upgrade is interrupted

Keep your existing settings file and `.rehearsal/` folder. Start with:

```bash
npx @rehearsal-db/core doctor
npx @rehearsal-db/core init
```

`setup --write` creates missing files and ignore entries without replacing existing
settings. An invalid settings file is left as it is: back it up before generating a new
one and copying your choices across. After an upgrade, `init` shows optional settings
your file doesn't have yet.

If a dependency update fails, keep your settings file, baseline and lockfile while you
restore dependencies with your package manager. For ports, credentials or low disk
space, see [Troubleshooting](troubleshooting.md).

Rehearsal 2.9.0 and later have no install script. If npm, pnpm or Bun says it blocked
the install script of an older release, leave it blocked: `setup` does the same work.

Interactive commands make a quick check with npm for a newer Rehearsal release and tell
you about it; they never install anything. Turn the check off in the guide's
**Check for updates** or with `REHEARSAL_UPDATE_CHECK=off`. See
[update preferences](updating.md).

## Files Rehearsal creates

- `rehearsal.config.mjs`: your project's settings, which you review and commit
- `.rehearsal/`: baselines, runtime files and results, kept out of Git
- `.rehearsal/.gitignore`: keeps everything in `.rehearsal/` out of Git
- `.rehearsal/runtime.env`: local-only variables for your app
- `.rehearsal/results/`: summaries of recent runs, shown by
  `npx @rehearsal-db/core result`, and output from recent failed proofs and app starts
- `infrastructure/rehearsal/supabase/config.toml`: local settings for Supabase projects

Keep `.rehearsal/` out of source control, even when its data is synthetic.

## Optional setup helpers

Readable helper scripts for
[Windows / WSL 2](https://github.com/Ddupasquier/rehearsal-db/tree/main/installers/windows),
[macOS](https://github.com/Ddupasquier/rehearsal-db/tree/main/installers/macos) and
[Linux](https://github.com/Ddupasquier/rehearsal-db/tree/main/installers/linux)
check your tools. By default they only check; installing anything needs an explicit
option, and they never install Node.js or Docker or start a database. Read their
[shared behavior](https://github.com/Ddupasquier/rehearsal-db/blob/main/installers/README.md)
first.
