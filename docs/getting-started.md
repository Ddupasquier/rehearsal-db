# Set up Rehearsal and test your first migration

Test migrations in a temporary PostgreSQL or Supabase database on your computer.
Rehearsal loads sample data, applies the migrations you approve and runs your tests.

- **Want a demo?** The [SQLite sample](commands.md#try-a-sample-rehearsal) needs
  a [supported Node.js 24 or 26 build](sqlite.md#requirements), `lsof` and `ps`.
  Run `npx @rehearsal-db/core try` without a project or Docker. To practice fixing a
  failed migration, try the [PostgreSQL tutorial](tutorial.md) with Docker.
- **Prefer VS Code?** [Start from the dashboard](vscode.md#install-from-marketplace).
- **Using SQLite?** Follow [SQLite rehearsals](sqlite.md). You can skip Docker.
- **On Windows?** Set up [WSL 2](#windows-use-a-wsl-2-linux-workspace) first.

For PostgreSQL projects using [Prisma Migrate 7](prisma-7.md),
[Prisma 8 RC](prisma-8.md), [Drizzle](drizzle.md), [Knex](knex.md) or
[TypeORM](typeorm.md), follow the guide for your tool. For plain SQL, continue below.

## 1. Check the required tools

Use **Node.js 22, 24 or 26** with npm (24 recommended) and start Docker or another
Docker-compatible engine. For Supabase, also install a
[supported Supabase CLI version](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md).

Check your tools from a terminal.

```bash
node --version
npm --version
docker info
```

`docker info` should print details about your Docker engine.

For **PostgreSQL**, download the database image once.

```bash
docker pull postgres:17-alpine
```

Rehearsal uses the local image during a run. The Supabase CLI downloads its own
images the first time it starts.

### Windows: use a WSL 2 Linux workspace

On Windows, run Rehearsal inside **WSL 2**, Windows' built-in Linux environment.
Use Linux versions of Node.js and npm. PostgreSQL and Supabase also need Docker.

1. Follow Microsoft's [WSL installation guide](https://learn.microsoft.com/en-us/windows/wsl/install)
   to set up a WSL 2 Linux distribution.
2. Keep your project in Linux's own files, such as `/home/your-name/projects/app`, not
   under `/mnt/c` or another Windows drive.
3. Install **Linux** Node.js and npm. In the Linux terminal, check your environment.

   ```bash
   node -p "process.platform"
   pwd
   ```

   Node should report `linux` and `pwd` should show a Linux path. For PostgreSQL or
   Supabase, also set up a Docker-compatible Linux engine and check that
   `docker info --format '{{.OSType}}'` prints `linux`.

4. For VS Code, install Microsoft's **WSL** extension and run `code .` from your
   project's folder. Check that the window shows the **WSL** indicator, then install
   Rehearsal's extension there.
5. Continue in that Linux terminal. For PostgreSQL or Supabase, return to
   [step 1](#1-check-the-required-tools). For SQLite, follow the [SQLite guide](sqlite.md).

WSL support is still a preview. The exact limits are in
[Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location).
Don't use a hosted database to work around a setup problem.

## 2. Install Rehearsal

Run this in the folder containing your application's `package.json`.

```bash
npm install --save-dev @rehearsal-db/core
```

Since Core 2.9.0, installing Core no longer creates `rehearsal.config.mjs`.
You'll create it in the guide. In a workspace, install and run Core in the app folder.

Use the full name `npx @rehearsal-db/core` because
a bare `npx rehearsal` can fetch an unrelated npm package
when Rehearsal isn't installed in the current folder.

## 3. Open the guide

```bash
npx @rehearsal-db/core
```

The terminal guide checks your project and puts the recommended step first. Review
each change before confirming. Press `Ctrl+Z` at a menu to leave the guide.

| Stage  | What you're doing                  | Guide steps                                                                     |
| ------ | ---------------------------------- | ------------------------------------------------------------------------------- |
| 1 of 4 | Create the settings file           | **Set the stage**                                                               |
| 2 of 4 | Decide what sample data is safe    | **Draft a first baseline**, or **Prepare the script** and **Review the script** |
| 3 of 4 | Save the sample data as a baseline | **Create the baseline**                                                         |
| 4 of 4 | Rehearse and try your app          | **Run a rehearsal**, **Open the sandbox app**                                   |

The [glossary](glossary.md) explains baseline, sandbox and proof.

## 4. Create your settings file

Choose **Set the stage** to preview `rehearsal.config.mjs`, the local runtime
files and the entries that keep those local files out of Git.

Check the migration folder, app startup command, ports and anything marked `CHECK`.
The **proof** command runs tests after the migrations. Choose a command such as
`npm test` that checks the behavior your migration affects.

For local rehearsals, Core rejects hosted targets and filters inherited credentials.
Your app or tests can still [load their own `.env` files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).
Check that they use local settings.

Confirm to create the files. Rehearsal preserves your existing settings.

Without the guide, `npx @rehearsal-db/core setup` shows the same preview and
`npx @rehearsal-db/core setup --write` creates the files.

If your app uses local Google or GitHub sign-in through Supabase, follow
[Supabase authentication](configuration.md#supabase-authentication) to set up its
credential file. Keep credentials out of files you commit.

Already have a settings file in a subfolder? Keep using the path Rehearsal reports, or
follow the [relocation guide](configuration.md#move-an-existing-config-to-the-project-root).

## 5. Prepare your sample data

A **baseline** saves the sample rows and which migrations they already include.
Rehearsal starts from that same data each time. Use made-up rows with edge cases,
such as missing email addresses or old formats. Keep raw production data out.

### The quick way: let Rehearsal draft it

Choose **Draft a first baseline**. Rehearsal builds sample rows from your migrations.

1. Select the newest migration your sample rows should already include. Usually
   that's the last migration you deployed. Every later migration becomes a
   **candidate**, one you'll rehearse.
2. It shows the sample rows, the list of included migrations and the privacy policy it
   drafted. Nothing is written until you approve.
3. Choose **Create the baseline** to save it.

If the baseline includes your newest migration, nothing is waiting to run. To try
a change, add a migration or use the [tutorial](tutorial.md).

### Bringing your own sample rows

Follow [the baseline input formats](baselines.md#required-inputs) to supply sample
rows and a matching migration history. Choose **Prepare the script**, then
**Review the script** to decide how each column is handled. **Create the baseline**
checks those decisions and saves the starting data.

## 6. Check that you're ready

At **Stage 4 of 4**, you can check your setup independently in a terminal.

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix. Fix it and run it again.
Don't work around a check or add a hosted database address.

## 7. Run your first rehearsal

Choose **Run a rehearsal**. Review the full list of migrations after your baseline
and confirm. Rehearsal loads the baseline into a disposable local database, applies
the migrations in order, checks the database and runs your tests. A passing run
ends with a line like this.

```text
✓ Rehearsed 1 migration · proof passed (npm test) · 2.1s
```

A failure can look like this.

```text
✗ 20260201000000_add_status.sql failed · details in .rehearsal/results/20261205T120000Z-run-1a2b3c4d.json
```

The lines above the result explain the failure. If the migration has never been
deployed, fix it and run again. If it has already been deployed, write a new migration.
See [Run results](commands.md#run-results) or [Troubleshooting](troubleshooting.md).

By default, Rehearsal then stops the app and database it started, keeping their data
for next time. Your baseline never changes.

Using a copy of real data is a separate, explicitly approved step, described in
[Production-shaped preparation](production-source.md). Never put source database
credentials in your settings file.

## 8. Try your app on the rehearsed database

If your project starts an app, choose **Open the sandbox app** or run this command.

```bash
npx @rehearsal-db/core open
```

Open the local address it prints and use your app as you normally would. Press `Ctrl+C`
when you're done. Your changes to the database are kept for the next session.

Under **Manage the local runtime**, **Verify** checks the sandbox and **Stop**
keeps its data. **Reset** discards your edits and restores the baseline.
**Discard** deletes this project's throwaway database.

[Runtime lifecycle](runtime-lifecycle.md) covers how long data is kept, cleaning up disk
space and recovering from an interruption.

## Run Rehearsal from scripts and CI

For scripts, use the [CLI commands](commands.md) to review and confirm the exact
set of migrations. The optional [GitHub Action](ci.md) does this automatically
on a GitHub-hosted runner using synthetic or reviewed, sanitized inputs you commit.

## If setup or an upgrade is interrupted

Keep your settings file, lockfile and `.rehearsal/` folder. Run
`npx @rehearsal-db/core doctor` to see what's missing. Follow
[setup recovery](configuration.md#paths) to restore missing files or
[the upgrade guide](updating.md) to check an update. Leave any blocked install
script from an older version disabled.

Interactive commands check npm for new releases. To turn off this check, use
**Check for updates** in the guide or set `REHEARSAL_UPDATE_CHECK=off`.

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

The [optional setup helpers](https://github.com/Ddupasquier/rehearsal-db/tree/main/installers)
check prerequisites on Windows, macOS and Linux. They never install Node.js or
Docker or start a database. Review their
[options](https://github.com/Ddupasquier/rehearsal-db/blob/main/installers/README.md)
before requesting installation.
