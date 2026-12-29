# Troubleshooting

Start with:

```bash
npx @rehearsal-db/core doctor
```

Doctor names each missing or unsafe item. If you still need help, run
`npx @rehearsal-db/core support`, review the report, and attach it to a GitHub issue.

## npx asks to install `@rehearsal-db/core`

For the standalone [sample](commands.md#try-a-sample-rehearsal), `npx` may offer to
download Core. Check the package name is `@rehearsal-db/core` before continuing.

For a project command, decline the prompt. Check that you're in the folder
containing your app's `package.json`, then install Core there.

```bash
npm install --save-dev @rehearsal-db/core
npx @rehearsal-db/core --help
```

Do not use `sudo` or require a global install.

## No `rehearsal.config.mjs` after installing

Since Core 2.9.0, installing the package leaves setup to you. Run
`npx @rehearsal-db/core` in your application folder and choose **Set the stage**.
If an older version's install script was blocked, leave it blocked.

To use commands directly, run the first command to preview the files. Review them
before running the second command to create them.

```bash
npx @rehearsal-db/core setup
npx @rehearsal-db/core setup --write
```

This works the same with npm, pnpm, Yarn and Bun. Existing supported configs stay in
place; run `npx @rehearsal-db/core init --json` and inspect `data.destination` to find the active path.
To move it, follow the [config relocation guide](configuration.md#move-an-existing-config-to-the-project-root).

## No `package.json` was found in this folder

Setup and init read `package.json` to choose the package manager and the
application commands. Run Rehearsal from the folder that holds it, usually the
repository root. If the file exists but is reported as invalid, it is not a JSON
object; fix its syntax and rerun.

## Setup says this Node.js version is unsupported

**For SQLite or the `try` demo**, check the [SQLite requirements](sqlite.md#requirements).
You need a supported Node.js 24 or 26 build, `lsof` and `ps`. Node.js 22 lacks the
required SQLite authorizer API. For dashboard checks, the Node.js version bundled
with VS Code also matters.

**For PostgreSQL or Supabase**, use Node.js 22, 24 or 26 and check your migration
tool's [requirements](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md).
With nvm, switch the current shell to the recommended Node.js 24 LTS.

```bash
nvm install 24
nvm use 24
node --version
```

Then restore the project's dependencies with its existing package manager.
The guide checks Node.js before writing setup files.

## Doctor says a file or the baseline does not exist

On a new project, doctor names each missing input relative to the project, for example
`database/migrations does not exist.` Create the file the check names, or point
`rehearsal.config.mjs` at its real location. Run `rehearsal setup` to preview the
first-run files.

`No sanitization policy has been created yet` means the policy file, usually
`infrastructure/rehearsal/sanitization-policy.json`, is missing. Doctor reports it once,
in the sanitization policy check, and its suggestion names the step that creates the
policy: usually `rehearsal baseline draft --through=<migration>`, or
`rehearsal baseline prepare --records=<path> --ledger=<path>` for a project
`baseline draft` doesn't support. If the policy already exists somewhere else, point `rehearsal.config.mjs` at it.

`No baseline has been created yet` means `.rehearsal/current` is missing. Doctor says so
once and leaves out the baseline permission and migration history checks until a
baseline exists. Its suggestion names the command for your project: usually
`rehearsal baseline draft --through=<migration>`, then the `baseline create` command
the draft prints (see [Baselines](baselines.md#draft-the-first-baseline)). Then run
`rehearsal doctor` again. `candidates`, `start` and `status` report the same thing until
a baseline exists.

## Doctor says Docker is unavailable

Doctor tells two cases apart:

- **The docker command was not found on PATH** (`Engine: docker command not found.`,
  `DOCKER_CLI_MISSING` from runtime commands). Install a Docker-compatible engine
  (Docker Desktop, Colima, OrbStack or Rancher Desktop on macOS; Docker Engine on
  Linux), open a new terminal so `docker` is on `PATH`, then rerun `rehearsal doctor`.
- **Docker is installed, but the selected engine is not running or not reachable**
  (`Engine: installed but not running.`, startup evidence `engine_unavailable`). Start
  Docker Desktop or run `colima start`, confirm `docker info`, then rerun
  `rehearsal doctor`.

Other selection problems, such as an ambiguous or remote context, keep the general
message. Restarting the computer is rarely necessary.

Until an engine runs, the commands `rehearsal inspect capabilities` lists as offline
still work, such as `run --dry-run`, `candidates` and `inspect migrations`. When the
`docker` command is missing, container commands name them as they refuse. SQLite
projects need no Docker at all.

For an unexpected Colima start or stop, inspect `npx @rehearsal-db/core environments` and
review the [runtime ownership settings](runtime-lifecycle.md). Read-only commands never
start it; automatic startup and owned-idle stopping require explicit settings.

A container stuck in `starting` or `unhealthy` is a runtime dependency failure, not
a confirmed migration error or memory shortage. Preserve the safe failure report,
inspect local service health and review available CPU/memory/disk measurements before
retrying. Recognized Supabase startup observations describe provider messages, not
proven causes; `unknown` means safe evidence was unavailable. The report also names
services that never became healthy (`not_healthy` when the provider gave no state) and
one-shot container exits (`container_exit_N`, or `container_killed` for exit 137,
which a memory shortage often causes), never their logs. When Supabase fails to
start with under 2 GiB of engine memory free, the failure adds a `Low engine memory`
hint with the free and total memory and the running container count; stop stacks you
own or give Docker or Colima more memory before retrying. Rehearsal does not retry
startup automatically, change engine settings or bypass health checks.

## Docker or Colima is out of disk space

Inspect the active engine without starting it:

```bash
npx @rehearsal-db/core environments
```

Review the reported disk warning and configured headroom before starting more work.
[Runtime lifecycle](runtime-lifecycle.md) explains measurements and capacity settings;
do not lower thresholds simply to hide recurring failures.

Preview what Rehearsal can safely remove:

```bash
npx @rehearsal-db/core cleanup --include-images
```

Review the list, then add `--write` and the printed `--confirm-cleanup` digest. Rehearsal
keeps the newest Supabase image for each service, refuses images used by any running or
stopped container, and never runs a global Docker or volume prune. Add
`--include-runtime` only when this project's disposable database may also be removed.

For example, copy the full digest from your preview:

```bash
npx @rehearsal-db/core cleanup --include-images --write --confirm-cleanup=PASTE_FULL_DIGEST_HERE
```

For a full Colima disk, follow the engine's reviewed capacity procedure and
[resource guidance](runtime-lifecycle.md). VM changes can affect other projects.
Never substitute global Docker or volume pruning for scoped Rehearsal cleanup.

## The Docker engine cannot see the project folder

Knex migrations run in an isolated worker container. Rehearsal copies the migrations,
Knex and the worker's programs into the project's runtime folder and mounts them
read-only. When the engine cannot see the project, the command fails with
`The Docker engine cannot see <project folder>`. No worker is created.

This happens when the project is outside the folders the engine shares, for example on
an external drive while Colima shares only your home folder. Share the project folder,
then run the command again:

- **Colima:** add the folder to `mounts` in your profile's `colima.yaml`
  (`~/.colima/default/colima.yaml` for the default profile), then run `colima stop` and
  `colima start`. Read-only (`writable: false`) is enough. Once `mounts` lists any
  folder, Colima shares only the folders listed, so keep your home folder in the list
  if other projects need it. Stopping Colima stops every container it runs, including
  other projects' stacks.
- **Docker Desktop:** add the folder under Settings > Resources > File sharing.

## The guide does not show styled menus

Rehearsal uses numbered menus when terminal styling is unavailable, `NO_COLOR` is set, or
`--plain` is used. Enter the number beside your choice. This is the same workflow and has
the same safety checks.

If `npx @rehearsal-db/core` without a command prints help, it is not connected to an
interactive terminal. Run it directly in a terminal rather than through a pipe or background task.

## Doctor says the PostgreSQL image is unavailable

Rehearsal will not download an image during a rehearsal. Pull and review the exact image
declared in `rehearsal.config.mjs`, then rerun Doctor:

```bash
docker pull postgres:17-alpine
npx @rehearsal-db/core doctor
```

If Doctor says Docker did not answer within 10 s, check that your local engine responds
with `docker info`, then rerun Doctor.

## Doctor reports a Supabase CLI problem

Doctor names the CLI it ran, for example `at node_modules/.bin/supabase`. Through
`npm run` or `npx`, the project's own CLI comes first on `PATH`.

- **Not found on PATH**: install the supported Supabase CLI version listed in
  [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md),
  in the project or on `PATH`.
- **Did not answer within 10 s**: the CLI is installed but slow to start, often the
  first time after a restart. Run `supabase --version` the same way you ran Doctor,
  then rerun Doctor.
- **Exited with code N** or **was stopped by a signal**: run the executable Doctor
  names with `--version` to see its own error, then repair or reinstall it.

## A port is already in use or cannot be bound

Rerun `rehearsal setup` to select a different available block. Setup checks both active
listeners and whether every selected port can be bound, then checks again before writing.
For an existing configuration, choose unique non-privileged ports and mirror them in the
dedicated Supabase config when using Supabase. Do not stop an unrelated database to make
defaults fit.

`port_in_use` reports an occupied bind; `port_unavailable` reports a denied or
unavailable bind. Neither proves a memory shortage. On Windows/WSL, an excluded TCP
range or host access policy can prevent binding even when no listener is visible.
In **Windows PowerShell**, inspect the host without changing it:

```powershell
netsh interface ipv4 show excludedportrange protocol=tcp
```

If the configured port (for example the tutorial's `59422`) is excluded, select a
different available port outside those ranges. For PostgreSQL, review
`runtime.databasePort` in `rehearsal.config.mjs`. For Supabase, review the configured
runtime ports and matching dedicated Supabase configuration together. Keep loopback
binding. Do not delete reservations, disable host security, prune resources or stop
someone else's listener to make the default work. Access-denied output is evidence
of a bind problem, not proof of a particular Windows reservation.

Microsoft documents the [read-only excluded-port command](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/netsh-interface).
Windows database execution still uses the [WSL 2 compatibility preview](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location), not native Windows database support.

## A candidate migration failed, but SQL and provider output are withheld

By default, Rehearsal keeps SQL, row values, constraint names and raw provider output
private. When the provider supplies a recognized SQLSTATE envelope, it reports that
code plus a fixed explanation and next step. PostgreSQL codes are
[provider-defined conditions](https://www.postgresql.org/docs/17/errcodes-appendix.html),
not guesses from the SQL text:

| Code              | Meaning                | Next step                                                                                 |
| ----------------- | ---------------------- | ----------------------------------------------------------------------------------------- |
| `42601`           | SQL syntax error       | Review malformed statements and punctuation.                                              |
| `23502`           | NOT NULL violation     | Review NULL values and backfill before enforcing the requirement.                         |
| `23503`           | Foreign-key violation  | Review missing referenced rows and migration ordering.                                    |
| `23505`           | Uniqueness violation   | Review duplicates before enforcing uniqueness.                                            |
| `23514`           | CHECK violation        | Existing or newly written rows do not satisfy the constraint; review/backfill them.       |
| `42P01` / `42703` | Missing table / column | Review schema qualification and migration ordering; this is not a confirmed syntax error. |

The failure also names the file and where the database tool says it failed: Supabase
reports the statement, counted from 1 within the file, and psql reports the line where
the failing statement ends. It gives the file's place among the confirmed migrations,
such as `migration 14 of 14 for primary`. Fix that file, review the new candidate set
with `rehearsal candidates`, then run again. To see the tool's own first error line,
run again with `--debug`. Rehearsal then also shows the token at the error position and
keeps the rest of the SQL withheld. That line can contain names or values from your
schema or data, so review it before sharing.

When Prisma Migrate, Prisma 8's compiled migrate, Drizzle Kit or Knex applies the
migrations, the failure names the tool and whether a confirmed candidate or the
baseline's own migrations failed, such as "The confirmed candidate native migration
failed (Drizzle Kit migrate, exit 1)". It names no file, because the tool's output stays
withheld. `run` exits 6 for a candidate and 4 for the baseline. A Knex failure whose
worker or database role cleanup Rehearsal could not confirm says so instead and keeps
its recovery evidence; review `rehearsal status` before you reset.

Unsupported or conflicting evidence remains unknown. The [CLI reference](commands.md)
describes structured failure output and attempted-input navigation. Diagnosis does not
automatically rewrite SQL, retry, reset or connect to a hosted database.

Inspect `rehearsal status` after failure. Owned runtime cleanup and baseline preservation
are separate facts; a failed operation does not prove SQL rollback or preservation of
your disposable sandbox edits. A warning that cleanup could not be confirmed requires
review before retrying. Follow the [break-and-fix tutorial](tutorial.md#5-break-a-migration-on-existing-data)
to practice safely on synthetic data.

## A migration ran past its 120-second budget

A migration file that Rehearsal applies itself gets up to 120 seconds: plain SQL,
dbmate, golang-migrate and Flyway files on PostgreSQL, and plain SQL, Prisma Migrate and
Drizzle Kit files on MySQL and MariaDB. A file still running then is stopped, and from
the first Core release after 2.20.0 the failure names it:

```text
Rehearsal stopped: 20260201000000_backfill_totals.sql ran past its 120-second budget and was stopped (migration 1 of 1 for primary).
```

The database reported no error, so there is no SQLSTATE and nothing more to see with
`--debug`. Check the file for statements that run for a long time, such as a backfill
over every row. On MySQL and MariaDB also check for a statement that waits on a lock,
for example while your application is connected to the sandbox; a PostgreSQL session
gives up on a lock after 10 seconds and reports that as its own error. If the file
normally finishes quickly, the container engine may be short of memory or CPU:
`docker stats --no-stream` shows what is using it.

Then run again. `rehearsal run` recreates the sandbox from the baseline first. Before
`rehearsal migrate`, run `rehearsal reset`: MySQL and MariaDB keep the statements that
ran before the file was stopped, and the sandbox refuses further migrations until it is
recreated. The failure is a candidate migration failure (exit 6), or an invalid baseline
(exit 4) when one of the baseline's own files ran out of time. The budget can't be
changed. Core 2.20.0 and older report the same stop as a local command that failed or
was interrupted, and `run` exits 9. Migrations that Prisma, Drizzle Kit, Knex or TypeORM
applies itself have a separate 120-second limit for the whole step, which names no file.

## Doctor says Git tracks or does not ignore `.rehearsal`

`.rehearsal` holds local data copies that must never be committed. If Git already tracks
files there, run `git rm -r --cached .rehearsal` (use the directory doctor names) and
commit; your local files stay. Files already pushed remain in Git history, so treat them
as shared. If the directory is not ignored, add `.rehearsal/` to your `.gitignore`.
A missing `.rehearsal/.gitignore` is recreated the next time Rehearsal writes there;
Rehearsal never replaces a file you put in its place.

## A Docker command refuses a SQLite project

`cleanup`, `resources`, `environments` and `stop-stale` manage Docker containers, and a
SQLite project runs none, so they stop with `CONTAINER_TARGET_REQUIRED` (exit 2) before
inspecting Docker. Use `status` to see the sandbox, `stop` to retire its connection
export and `discard --confirm-candidates=…` to remove it. See
[Keep or remove data](sqlite.md#keep-or-remove-data).

## Baseline checksum mismatch

Do not edit the checksum or manifest. The artifact is no longer the reviewed input.
Rebuild the generation through the project-owned baseline process.

## Historical migration changed

Restore the exact represented bytes or intentionally build and review a new baseline.
Renaming edited history into the candidate suffix does not repair lineage.

## Candidate confirmation mismatch

Run `rehearsal candidates` again. Review every filename, then confirm the new digest only
if the exact set is intended.
When no migration is pending there is nothing to review, and the refusal prints the
exact `--confirm-candidates=` value for the empty set.

## Migration failed

Treat the runtime as untrusted. Inspect `npx @rehearsal-db/core status` and resolve any cleanup
warning before retrying. Correct a new, unapplied candidate, then rerun Doctor and
candidate review with the new digest. For already deployed history, add a forward
migration instead. Failure does not prove rollback or preservation of sandbox edits.

## Application proof failed

The failure names a private file in `.rehearsal/results/` that holds the end of the
proof's output, with connection strings and tokens masked. Read it first, or set
`application.proofOutput` to `"print-tail"` to print its last lines in the terminal when
that output is safe to show. To try the
migrated sandbox by hand, run `npx @rehearsal-db/core open`; it keeps the applied
migrations. This does not work when `lifecycle.run` is `discard-after-run`, because that
mode removes the sandbox after a failure. Fix the app, adapter, fixture expectation or
migration, then run `rehearsal run` again. Do not weaken the proof to obtain a pass.

## The local application loads a hosted value from `.env`

Rehearsal removes undeclared hosted credentials from the child process environment, but
frameworks such as Vite may independently read project `.env` files after the process
starts. Give the configured `startCommand` or framework test mode an explicit safe local
override for the affected value. Do not delete or rewrite a developer's normal `.env`
file as part of a rehearsal.

## The application did not become ready

`run` and `open` wait for `application.readiness` before running proofs. When the
application misses it, the failure names the URL, the expected status, the last
response or connection error, how long Rehearsal waited and the configured timeout,
plus a private file in `.rehearsal/results/` with the start command's output.

- `no connection (ECONNREFUSED)`: nothing listened on that address. Check the port and
  host your start command uses, or read its output for a startup error.
- `last response HTTP 503` or another status: the application answered, but not with
  the expected status within the time allowed.
- If it was still starting, raise `application.readiness.timeoutSeconds`. A first
  rehearsal can be slower than a normal start because the database was just restored
  and migrated.

## `rehearsal open` cannot start the app

`open` requires `application.readiness` in `rehearsal.config.mjs`. Confirm that its URL
uses `localhost`, `127.0.0.1`, or `::1`, matches the app's sandbox port, and returns the
configured status after startup. Rehearsal leaves the verified database runtime running
when application startup fails, so retrying does not discard local database or Storage
changes.

## Local authentication fails

For Google or GitHub, confirm `supabase.authentication` is declared in
`rehearsal.config.mjs`, its ignored environment file exists with `chmod 600`, and the
provider has the printed local Auth callback registered. Rehearsal generates the
disposable Supabase provider block.

For legacy provider settings or a Doctor refusal, follow
[authentication configuration](configuration.md#supabase-authentication) rather than
weakening nonce checks or pasting secrets into tracked files or terminal output.

For the shortest supported copied-account flow, run:

```bash
npx @rehearsal-db/core identity connect
```

Leave that terminal open, then sign in through the sandbox application normally. Rehearsal
waits for one verified match and shows a redacted plan before it changes anything. If it
keeps waiting, finish the provider callback and confirm the reviewed matcher environment
value is available in the terminal that started Rehearsal. `Ctrl+C`, `Ctrl+Z`, or choosing
**Not now** stops only the owned application and leaves the database unchanged.

After a successful connection, sign out and sign in once so the application receives
fresh role claims. Rehearsal remembers the connection in the current disposable runtime;
`reset` deliberately removes that receipt, so the next copied-account connection requires
review again.

For a refused or ambiguous matcher, use the reported reason and
[Runtime and identity policies](runtime-policies.md). Complete ordinary local sign-in,
confirm the reviewed matcher input and narrow ambiguous matches; never force a claim
or bypass conflicting identity evidence.

## Runtime changes disappeared

`reset` deliberately restores the immutable baseline. `stop` should preserve Docker
state, but runtime removal or a failed migration discards untrusted state.

## Another Rehearsal operation is already running

Only one Rehearsal operation changes a project at a time. The refusal names the command
holding the lock and when it started, and exits with code `11` (`operation_in_progress`).
Wait for it to finish; `rehearsal activity` shows its progress. A `rehearsal open`
session holds the lock until you close it with `Ctrl+C` in its terminal. A guide waiting
at its menu does not hold the lock. If the named process no longer exists, the next command
recovers the lock automatically.

## `Ctrl+Z` exits instead of suspending

This is intentional at the guide's menus. It exits the entire Rehearsal session and
restores the terminal. Choose **Exit** for the same result. While a guided action runs,
`Ctrl+Z` and `Ctrl+C` cancel that action instead, then the guide exits with code `130`.

Use `--debug` only after ordinary output is insufficient. Diagnostics are redacted, but
you should still review output before sharing it publicly.
