# Getting started

Set up Rehearsal in an existing project to test migrations against a disposable local
database. Normal setup and rehearsal commands never connect to a hosted database.

To see a complete rehearsal first, run `npx @rehearsal-db/core try`. It rehearses a
bundled SQLite sample in a temporary folder, without your project or Docker
([how it works](commands.md#try-a-sample-rehearsal)). The [synthetic tutorial](tutorial.md)
is the full hands-on walkthrough.

## OS-specific setup files (optional)

Readable helpers are available for
[Windows / WSL 2](https://github.com/Ddupasquier/rehearsal-db/tree/main/installers/windows),
[macOS](https://github.com/Ddupasquier/rehearsal-db/tree/main/installers/macos) and
[Linux](https://github.com/Ddupasquier/rehearsal-db/tree/main/installers/linux).
They check prerequisites by default. Explicit install options use existing tools;
helpers do not install Node/Docker or start a database. Read their
[shared behavior](https://github.com/Ddupasquier/rehearsal-db/blob/main/installers/README.md)
before using an install option.

### Windows: use a WSL 2 Linux workspace

Run Rehearsal inside **WSL 2**, using Linux Node, project files and Docker.
Native Windows database execution is unsupported.

1. Follow Microsoft's [WSL installation guide](https://learn.microsoft.com/en-us/windows/wsl/install)
   to prepare a WSL 2 Linux distribution.
2. Keep the project in the distribution's Linux filesystem, such as
   `/home/your-name/projects/app`, rather than `/mnt/c` or a Windows-mounted drive.
3. Install supported **Linux** Node/npm and configure a Docker-compatible Linux engine.
   In the Linux terminal, check:

   ```bash
   node -p "process.platform"
   pwd
   docker info --format '{{.OSType}}'
   ```

   Both platform results must be `linux`; `pwd` must name a Linux-filesystem path.

4. For VS Code, install Microsoft's **WSL** extension and run `code .` from that
   directory. Confirm the window's **WSL** indicator, then install Rehearsal into the
   Linux extension host.
5. Continue below in that Linux terminal.

WSL compatibility remains a preview. Its exact target and editor support boundaries
are in [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location).
Do not substitute a hosted database to make setup pass.

The following steps use PostgreSQL or Supabase. For other workflows, follow
[SQLite setup](sqlite.md), [Prisma Migrate 7](configuration.md#native-prisma-migrations)
or [Prisma 8 RC compiled PostgreSQL](configuration.md#native-prisma-8-migrations).
These are separate profiles with their own requirements and limits.

## 1. Check the required tools

Use Node.js 22, 24 or 26 and npm; Node.js 24 LTS is recommended. Start your
Docker-compatible engine, then check:

```bash
node --version
npm --version
docker info
```

For **Supabase**, install the supported Supabase CLI version listed in
[Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md).
For **PostgreSQL**, download the reviewed local image once:

```bash
docker pull postgres:17-alpine
```

Rehearsal uses that image with downloads disabled during a rehearsal.

## 2. Install and open the guide

From the directory containing your application's `package.json`:

```bash
npm install --save-dev @rehearsal-db/core
npx @rehearsal-db/core setup
```

Use the scoped name: a bare `npx rehearsal` can fetch an unrelated npm package called
`rehearsal` when Rehearsal is not installed in that folder.

`setup` previews `rehearsal.config.mjs`, local runtime configuration and required
ignore entries. Review the migration directory, application start/proof commands,
ports and any `CHECK` markers, then create them with
`npx @rehearsal-db/core setup --write`. Existing files are never replaced. In the guide
(`npx @rehearsal-db/core`), **Set the stage** shows the same preview.

Core 2.9.0 and later have no install script; earlier releases tried to create these
files during installation. If npm, pnpm or Bun reports that it blocked Rehearsal's
install script, leave it blocked and run `setup`. In a workspace, run `setup` from the
application directory that should own the config. If a supported nested config already
exists, keep using the reported path or follow the explicit
[relocation guide](configuration.md#move-an-existing-config-to-the-project-root).

Interactive commands make a brief npm check for a newer Rehearsal release and show a
notice when there is one; they never install anything. To turn the check off, use the
guide's **Check for updates** or set `REHEARSAL_UPDATE_CHECK=off`. See
[update preferences](updating.md).

Choose a proof command that tests the behavior affected by your migration. For local
Google or GitHub sign-in, follow [Supabase authentication](configuration.md#supabase-authentication)
to configure the ignored credential file and callback; keep credentials out of tracked files.

## 3. Prepare safe baseline inputs

A **baseline** is the locked starting point restored before each rehearsal. Start with
small synthetic data, never raw production data.

| Input               | Purpose                                                 |
| ------------------- | ------------------------------------------------------- |
| Records             | Safe NDJSON rows, one JSON object per line              |
| Migration ledger    | Historical migrations represented by those rows         |
| Sanitization policy | A reviewed decision for every included table and column |
| Storage manifest    | Optional approved Supabase Storage files                |

For example:

```json
{ "table": "widgets", "row": { "id": 1, "name": "Synthetic Widget" } }
```

For a SQLite or Supabase project, or a PostgreSQL project with plain SQL, Prisma
Migrate 7, Prisma 8, Drizzle or Knex migrations, choose **Draft a first baseline** in the
guide. It asks which migration the baseline
already includes, shows the drafted records, ledger and policy, and writes them only
when you approve; then choose **Create the baseline**. Without the guide, `setup`
prints the exact `baseline draft --through=<migration>` command; see
[Commands](commands.md#setup-and-baseline).

The guide discovers conventional project-local files such as
`rehearsal/sanitized-data.ndjson` and `rehearsal/migration-ledger.json` without printing
row values. Then:

1. **Prepare the script** creates a draft sanitization policy.
2. **Review the script** asks you to classify every included table and column.
3. **Create the baseline** validates and activates the reviewed inputs.

Undecided policy fields block activation. The ledger must match the exact historical
SQL represented by the data; generate real-project history through reviewed project
tooling. See [Baselines](baselines.md) for formats and the [tutorial](tutorial.md) for
complete synthetic inputs.

## 4. Reach READY

Follow the guide's recommended action through its four stages until it reports `READY`.
The same prerequisite check is available directly:

```bash
npx @rehearsal-db/core doctor
```

If it reports `NOT READY`, fix the named problem and retry. Do not bypass checks or
add a hosted connection string.

## 5. Run the rehearsal

Choose **Run a rehearsal**, review the exact candidate list and approve it.
Rehearsal restores the baseline, applies only approved migrations, verifies the local
database and runs your configured application proof. By default it then stops the
app it launched and its database targets, retaining their data. The baseline is unchanged.

Production-shaped preparation is a [separate, explicitly approved workflow](production-source.md).
Never place source credentials in the runtime configuration. In that workflow,
`refresh` obtains a newly verified copy; `reset` restores the baseline you already have.

## 6. Use the sandbox and clean up

Choose **Open the sandbox app**, or run:

```bash
npx @rehearsal-db/core open
```

Use the printed local URL until you press `Ctrl+C`. By default the app and database
targets then stop, retaining database and Storage edits for your next `open` session.

- **Verify** checks the current runtime.
- **Reset** discards runtime edits and restores the baseline.
- **Stop** stops services while retaining local state.
- **Discard** removes this project's disposable runtime and volume.

For retention settings, resource cleanup or interruption recovery, see
[Runtime lifecycle](runtime-lifecycle.md). Press `Ctrl+Z` at the guide's menu to exit
the whole session without leaving a suspended process.

## Command-line setup

Scripts and CI can use explicit commands:

```bash
npx @rehearsal-db/core setup --target=postgresql --write
npx @rehearsal-db/core doctor
npx @rehearsal-db/core candidates
npx @rehearsal-db/core run --confirm-candidates=PASTE_DIGEST_HERE
```

Replace `postgresql` with `supabase` when needed. See [CLI commands](commands.md) for
flags, confirmation digests and automation contracts.

### If setup or an upgrade is interrupted

Keep your existing config and `.rehearsal/`. Start with:

```bash
npx @rehearsal-db/core doctor
npx @rehearsal-db/core init
```

`setup --write` creates missing files and ignore entries without replacing existing
configuration. An invalid config is left intact: back it up before generating a new
one and copying your reviewed choices across. After an upgrade, `init` shows optional
settings missing from your existing config.

For a failed dependency update, preserve the config, baseline and lockfile while
restoring dependencies with your package manager. For ports, credentials or low disk
space, follow the matching [troubleshooting entry](troubleshooting.md).

## Files Rehearsal creates

- `rehearsal.config.mjs` — reviewed project configuration
- `.rehearsal/` — ignored baselines, runtime files and receipts
- `.rehearsal/.gitignore` — keeps everything in `.rehearsal/` out of Git
- `.rehearsal/runtime.env` — generated local-only application variables
- `.rehearsal/results/` — summaries of recent runs, shown by `rehearsal result`, and
  the output of recent failed proofs and application starts
- `infrastructure/rehearsal/supabase/config.toml` — Supabase-only local configuration

Keep `.rehearsal/` out of source control, including synthetic data.
