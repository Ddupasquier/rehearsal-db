# CLI commands

Run project commands from the directory containing `rehearsal.config.mjs`. Engine and
workload inspection/review commands need no project configuration. The examples
use `npx`, so a global install is not required.

| Find a command     | Reference                                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Everyday use       | [Try a sample](#try-a-sample-rehearsal) · [Guide](#guided-mode) · [Setup](#setup-and-baseline) · [Run and manage](#run-and-manage-the-local-sandbox) · [Inspection](#check-and-inspect) · [Cleanup](#clean-up-disk-space) |
| Data preparation   | [Source preparation](#optional-source-preparation) · [Identity association](#local-identity-association)                                                                                                                  |
| Detailed review    | [Migration review](#migration-review) · [Drizzle source references](#native-drizzle-review-and-exact-source-references) · [Common options](#common-options)                                                               |
| Advanced lifecycle | [Workloads](#participating-local-workloads) · [VM shutdown](#engine-status-and-reviewed-vm-shutdown) · [Container retirement](#completed-container-retirement) · [Sizing](#verified-baseline-sizing)                      |

## Try a sample rehearsal

On macOS, Linux or WSL 2, use a [supported Node.js 24 or 26 build](sqlite.md#requirements)
with `lsof` and `ps`. Node.js 22 lacks a SQLite feature this sample needs.

```bash
npx @rehearsal-db/core try
```

`try [--keep]` shows a complete rehearsal on bundled sample data, with no project, Docker
or database server. It copies a small SQLite library database with synthetic members,
books and loans, one pending migration and a proof script into a new private temporary
folder. It then runs `baseline create`, `candidates` and `run` there and explains each
step. `try` confirms the candidate digest itself only after checking that the pending
migration is the bundled file; in your project, you review the files first. It never
reads or writes the current directory.

The output ends with the run's one-line result and next steps for your own project. A
passing `try` removes its folder, and `--keep` keeps it and prints its path. After a
failure or `Ctrl+C`, the folder is kept and `try` prints the command that deletes it.
The commands inside `try` keep their operation locks and activity history in that
folder through `REHEARSAL_USER_STATE_DIRECTORY`.

If the system check fails, `try` stops before creating files and explains what to
install. It has no `--json` output. The [tutorial](tutorial.md) walks through a
PostgreSQL project with Docker.

## Guided mode

```bash
npx @rehearsal-db/core
```

The guide reads the current project state and recommends the next useful action. It stays
open after each action. An action holds the project lock only while it runs, so another
terminal or the VS Code extension can use the project while the guide waits at its menu.
Press `Ctrl+Z` at the guide's menus to exit the session. While an action runs, `Ctrl+C`
or `Ctrl+Z` cancels it the same way as the typed command, and the guide then exits with
code `130`.

Use `npx @rehearsal-db/core guide` for the same screen or add `--plain` to use numbered menus
without decorative terminal styling. When input or output is not an interactive terminal,
`npx @rehearsal-db/core` without a command prints help instead of waiting for input.

## Setup and baseline

| Command                                                                    | What it does                                                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `npx @rehearsal-db/core setup`                                             | Detect the database and preview its setup files.                                     |
| `npx @rehearsal-db/core setup --target=supabase`                           | Preview Supabase setup files.                                                        |
| `npx @rehearsal-db/core setup --target=postgresql`                         | Preview PostgreSQL setup files.                                                      |
| `npx @rehearsal-db/core setup --target=sqlite`                             | Preview SQLite setup files.                                                          |
| `npx @rehearsal-db/core setup --target=mysql`                              | Preview MySQL setup files.                                                           |
| `npx @rehearsal-db/core setup --target=mariadb`                            | Preview MariaDB setup files.                                                         |
| Add `--write` to any setup command                                         | Create the previewed files without overwriting.                                      |
| `npx @rehearsal-db/core init`                                              | Preview the current config template without writing.                                 |
| `npx @rehearsal-db/core init --write`                                      | Create only `rehearsal.config.mjs`.                                                  |
| `npx @rehearsal-db/core baseline draft --through=<migration>`              | Preview a ledger, synthetic records and a privacy policy built from your migrations. |
| Add `--write` to `baseline draft`                                          | Create those files without overwriting.                                              |
| `npx @rehearsal-db/core baseline prepare --records=<path> --ledger=<path>` | Preview a sanitization-policy draft.                                                 |
| Add `--write` to `baseline prepare`                                        | Write the draft for human review.                                                    |
| `npx @rehearsal-db/core baseline create --records=<path> --ledger=<path>`  | Create and activate a baseline from safe local inputs.                               |

Add `--assets=<manifest.json>` to `baseline create` only for approved local Supabase
Storage files. `baseline create` and `baseline prepare` are local-only.

`baseline draft` supports SQLite, Supabase and PostgreSQL projects with plain SQL,
Prisma Migrate 7, Prisma 8, Drizzle, Knex or TypeORM migrations; drafts for Prisma,
Drizzle and Knex need Core 2.11.0 or later, and TypeORM drafts Core 2.18.0
or later. It never opens your database: it
builds a new one from your migrations through `--through` (a file name, Prisma folder or
14-digit version; for Drizzle, the journal's last tag; for Knex, a migration file; for
TypeORM, a built migration file; for
Prisma 8, the graph's newest migration folder) and adds three synthetic rows per table. Tables your migrations already fill keep their rows. With
`--write` it creates the ledger, the records and, only when none exists, the configured
privacy policy with every column `KEEP`; it never overwrites a file. Then run the
`baseline create` command it prints. The paths below are the default config's; with
`--config` for another config, the records and ledger go to a folder named after its
config file, such as `rehearsal/publication/`, and the printed command names that
config; see [Drafts for another config](baselines.md#drafts-for-another-config).

- SQLite writes `rehearsal/sqlite-ledger.json` and `rehearsal/synthetic.sqlite`; see
  [SQLite rehearsals](sqlite.md#draft-the-first-baseline).
- PostgreSQL writes `rehearsal/migration-ledger.json` and
  `rehearsal/synthetic-data.ndjson`. It builds the database in a throwaway container
  from the configured image, with no published port, and removes it afterwards; see
  [Baselines](baselines.md#draft-the-first-baseline). Prisma Migrate 7 and Drizzle
  projects get their tool's own ledger rows. Knex, TypeORM and Prisma 8 projects get the ledger
  their own tool records when the draft runs it in a rehearsal's isolated runner, on a
  port bound to `127.0.0.1` only.
- Supabase writes the same two files. It builds the database in a throwaway local stack
  under its own project ID, records the statements the Supabase CLI applied as the
  ledger, and stops and removes the stack afterwards.

`setup --write` is idempotent: supported existing config files and completed runtime
files remain unchanged, while missing safe ignore entries may be appended. On upgrades,
`init` first lists important optional settings that are available but not enabled, then
prints the installed release's template for comparison. `init --write` never replaces an
existing config.

## Run and manage the local sandbox

| Command                                                        | What it does                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| `npx @rehearsal-db/core run --confirm-candidates=<sha256>`     | Reset, apply exact candidates, launch the app, and run its proofs.  |
| `npx @rehearsal-db/core open`                                  | Start, verify, and keep the configured application open.            |
| `npx @rehearsal-db/core migrate --confirm-candidates=<sha256>` | Apply the exact candidates without resetting existing runtime data. |
| `npx @rehearsal-db/core start`                                 | Start an existing verified runtime.                                 |
| `npx @rehearsal-db/core verify`                                | Verify the current runtime and receipt.                             |
| `npx @rehearsal-db/core reset`                                 | Discard runtime edits and restore the baseline.                     |
| `npx @rehearsal-db/core stop`                                  | Stop the runtime but keep its local state.                          |
| `npx @rehearsal-db/core discard`                               | Remove this project's disposable runtime and volume.                |
| `npx @rehearsal-db/core cleanup`                               | Preview conservative cleanup without removing anything.             |

After `reset`, the next step names `rehearsal run` when candidate migrations are
waiting, with their count, for example
`Next: 2 candidate migrations are waiting; run rehearsal run to rehearse them, or rehearsal open or rehearsal verify.`
With none waiting, it names `verify`, and `open` when an application launch is
configured. `reset --json` returns the same sentence in `data.nextAction`.

After a `run` passes, `candidates` lists its files as already applied to the current
sandbox, shows `Pending: 0` with an `Already applied to the current sandbox:` count, and
`status` names the same files. `run` restores the baseline and applies them again.
After a failed `run`, `status` names the file to fix, or says the file has changed since
and that `rehearsal run` rehearses the change. These lines are terminal output only; in
`candidates --json`, `candidateCount` still counts only migrations the sandbox does not
hold yet.

### Run results

`run`, `verify` and `reset` end with one line that says what happened. When `run` fails
after its sandbox is ready, the lines before it list the progress: each target's
restore and applied migrations, the stages that passed, the one that failed and those
that did not run. A `Sandbox:` line then says whether the sandbox is still available,
stopped with its data or discarded under `lifecycle.run`, and which command to use next.
These lines are terminal output only; `--json` output is unchanged.

```text
✓ Rehearsed 1 migration · proof passed (npm test) · 2.1s
✗ 20260201000000_add_status.sql failed · details in .rehearsal/results/20261205T120000Z-run-1a2b3c4d.json
```

When a migration fails, the failure's first line names the file, where the database
tool says it failed and the file's place among the confirmed migrations:

```text
Rehearsal stopped: 20261208230000_account_data_deletion.sql failed at statement 1 (migration 14 of 14 for primary). The database reported a SQL syntax error.
```

Supabase reports the statement, counted from 1 within the file; psql reports the line
where the failing statement ends. The first suggestion names the file to fix. SQL text
and the tool's output stay withheld. The terminal states the cause once, gives the
database's error code on the `Actual:` line and prints the statement that no SQL change
or retry was made as a `Note:`; `--json`, `--debug` and the saved result keep every
field, and the diagnostic ID is the same. With `--debug`, the output adds the tool's first
error line and the token at its error position; that line can contain names or values
from your schema or data.

Rehearsal also keeps that first error line, and the token when there is one, in
`.rehearsal/results/<result>-database-error.json` whenever a Supabase or PostgreSQL
migration fails and the failed file is known, with or without `--debug`. The file is
owner-only (`0600`), connection strings, JWTs, bearer tokens and Supabase keys in it
are masked, and only the 20 newest are kept. It is not printed, is not part of the
summary or of any `--json` output, and stays on your machine unless you confirm a
[`result explain`](#explaining-a-failed-migration) request that shows it. Delete the
file if you do not want it kept.

Prisma Migrate, Prisma 8, Drizzle Kit, Knex and TypeORM apply migrations with their own
tools, and Rehearsal withholds their output, also with `--debug`, so their failures name
no file. Drizzle Kit, Knex and TypeORM also apply all pending migrations in one
transaction and roll every one back when one fails, so the database keeps no record of
which migration stopped them. MySQL and MariaDB can't roll a Knex or TypeORM run back:
see [when a Knex migration fails](mysql.md#when-a-knex-migration-fails) and
[when a TypeORM migration fails](mysql.md#when-a-typeorm-migration-fails).

Once a command passes its candidate confirmation, Rehearsal saves a summary in the
primary target's `.rehearsal/results/`: one file per result plus a copy named
`latest.json`. The directory is owner-only (`0700`), each file is `0600` and written
through a temporary file and a rename, and only the 20 newest results are kept. A
command refused before it starts, such as one without a confirmation, saves nothing.
If a summary cannot be saved, the command keeps its own outcome and exit code, says so
on the final line and adds a JSON warning. `--json` output from these commands is
otherwise unchanged.

`npx @rehearsal-db/core result` shows the latest summary, including a
`Failed migration:` line when a migration failed. With `--json`, `data.state` is
`present` or `absent`, `data.path` names the result file and `data.result` holds the
summary (schema version `1`): `resultId`, `command`, `outcome` (`passed`, `failed` or
`cancelled`), `line`, `startedAt`, `finishedAt`, `durationMs`, `runtimeDurationMs`,
`operationId` (the matching `activity --json` operation, or `null`), `targets`,
`candidateSha256`, `migrations` (a `run`'s confirmed candidate files with `target`,
`filename` and `sha256`; empty for `verify` and `reset`), `proofs` (`kind`, `target`,
`command`, `outcome`, `exitCode`) and `failure` (`category`, `code`, `exitCode`,
`diagnosticId`, `message`, `suggestions` and `migration`). `failure.migration` is
`null` unless Rehearsal knows which file failed. Then it holds `target`, `filename`,
`sha256`, `position` (counted from 1 among that target's `migrations`, or `null` when
the file is not one of them, such as a baseline file), and `statement` and `line` as
the database tool reported them, or `null`. Results saved by earlier versions hold
only `filename` and `sha256`. Unknown schema versions and fields are refused.

#### Explaining a failed migration

`result explain` is optional and off until you use it. It asks Claude, through the
Anthropic API and your own API key, why the migration in the latest saved result
failed. Only this command and [`candidates review`](#production-risk-review-with-claude)
send a migration's SQL anywhere, and each does so only after you have seen the exact
text.

```bash
npx @rehearsal-db/core result explain
npx @rehearsal-db/core result explain --confirm-explain=<digest>
```

The first command sends nothing. It prints the destination, the model, the
instructions and the exact text of the request, then a digest of all of them. The
text is the saved summary's failure code, category, message, failed-migration line,
suggestions and that target's migration filenames, then the database's first error
line and error token when Rehearsal kept them for this result, followed by the full
text of the failed migration file. Table rows, baseline data, credentials, environment
values, paths, other migration files and the rest of the database tool's output are
never included. The error line can itself contain names or values from your schema or
data, such as a duplicate key's value.
Connection strings, JWTs, bearer tokens and Supabase keys found in the file are masked
first; anything else in the file is sent as written, so read the preview.

The second command sends that text once, and only when `ANTHROPIC_API_KEY` is set and
the digest still matches. Editing the file, running again or choosing another model
changes the digest, and the request is refused until you review the new preview.
Rehearsal prints the answer and the tokens used, saves nothing and changes nothing:
the answer is a suggestion to review. When no error line was kept, the preview says so and the model reasons from the SQL alone and
may say it is unsure. Anthropic bills the request to your key.

The default model is `claude-opus-5-5`; set `REHEARSAL_EXPLAIN_MODEL` to another Claude
model ID to change it. The request has a three-minute deadline and follows no
redirects. With `--json`, `data.state` is `unavailable` (with `reason` and `message`),
`preview` (with `destination`, `model`, `apiKeyPresent`, `digest`,
`includesDatabaseError`, `instructions`, `text` and `confirm`) or `explained` (with `model`, `answeredBy`, `inputTokens`,
`outputTokens` and `explanation`).

When the latest result failed without naming a migration file, `result explain` asks
about that instead. This covers a refusal, a failed proof, an application that did not
start, and a migration that failed under Prisma Migrate, Prisma 8, Drizzle Kit or
Knex, which report no file. The text is then only the saved summary: the failure code, category, message
and suggestions, the number of environments and migrations, and each proof's kind,
outcome and exit code. No SQL, proof command or proof output is included, and paths
Rehearsal recognises in its own message are replaced with `[path]`. A two-part relative
path without a file extension, such as `supabase/migrations`, is not recognised, so
read the preview.

An explanation is unavailable when there is no saved result, the last result did not
fail, the named file is missing or has changed since the run, or the file is larger
than 256 KiB.

Summaries hold no row values, SQL, command output, environment values or connection
strings, and messages pass the same redaction as terminal output. A failed project command also
reports `error.context.proof` with its `kind`, `target`, `command` and `exitCode`.

When a preparation command, dependent proof or application proof runs and fails,
Rehearsal saves its output in the same directory as
`<time>-proof-<id>.log`, an owner-only (`0600`) text file, and names it in the failure,
in `error.context.proof.outputFile` and in the saved summary's suggestions. The file
keeps the last 65,536 characters of stdout and of stderr, with terminal colors removed
and connection strings, JWTs, bearer tokens and Supabase keys masked. Other text your
command prints is kept as printed, so keep secrets out of proof output. Only the 20
newest output files are kept. A command that could not start saves nothing, and
`outputFile` is `null` when the file could not be written.

When a config sets `application.proofOutput` to `"print-tail"`, a failed application or
dependent proof from that config also prints the last 12 lines of its stderr and of its
stdout, each cut to 240 characters, after the failure. The same masking applies and
terminal control characters are removed. The file is still saved. This is terminal
output only: `--json` output and preparation commands are unchanged. Without the
setting, the failure suggests it.

When the application's start command does not become ready, `run` and `open` stop it
and fail with `APPLICATION_READINESS_TIMEOUT`, or `APPLICATION_EXITED_BEFORE_READY` if
it exited first. Both use the `application_proof_failure` category (exit code 8). The
failure reports the readiness URL, expected status, last response or connection error,
elapsed time and configured timeout, and `error.context.readiness` holds the same
values. The start command's output is saved the same way, as `<time>-app-<id>.log`,
and named in `outputFile`.

### SQLite commands in Core 2.3.0

These additions require Core 2.3.0; Core 2.2.1 does not include them. Confirm
[publication](capabilities.md) in your installation channel.
`rehearsal database capabilities --json` reports engine-scoped capability and
availability separately. SQLite `reset` and `discard` require the exact
`--confirm-candidates` digest even with no pending migration. `stop` preserves the
file and retires only Rehearsal's connection export. Interrupted migrations retain
a dirty receipt; unknown worker closure refuses automatic recovery. Follow the
[SQLite guide](sqlite.md#failure-recovery) rather than container recovery steps.

When `containerRuntime.stopOwnedColimaWhenIdle` is enabled, `stop` and `discard` also
evaluate the owner-only engine receipt after all configured targets stop. Colima is
stopped only when Rehearsal started that exact VM boot and Docker has zero running
containers. Otherwise the command preserves the shared engine and prints the reason.

In a terminal, the guide displays candidate filenames and asks for confirmation. Before
`run`, the list also names files already applied to the current sandbox, because `run`
restores the baseline and applies them again, so the count matches the files `run`
applies. In a script, copy the digest from `candidates` into `--confirm-candidates`.
Adding, removing, reordering, or editing a migration changes that digest.

`open` does not reset the runtime or apply migrations. It starts and verifies every
configured database target, runs dependent preparation commands, and launches
`application.startCommand` with the declared local environment mappings. It waits for
`application.readiness`, then stays attached until `Ctrl+C` or `Ctrl+Z`. On exit it stops
only the application process group it launched, then applies `lifecycle.open`. The
default `stop-on-application-exit` stops them
with database and Storage changes preserved. Likewise, `lifecycle.run` can remain
explicit `keep-until-stop`, but defaults to `stop-after-run` for bounded work. Explicit
`discard-after-run` and `discard-on-application-exit` instead remove the owned disposable
runtime and its data volumes automatically, including after a subsequent proof failure or
interruption. Protected targets refuse these destructive modes. JSON reports the selected
mode, final state and whether runtime data was preserved or removed. See
[the lifecycle contract](runtime-lifecycle.md#what-remains-after-a-command).
While the ready application or copied-account sign-in session is attached, terminal
`Ctrl+C` and `Ctrl+Z` are handled as control bytes rather than suspending npm wrappers.
Rehearsal restores the prior terminal mode after retiring its owned application; it
never resumes or signals an invoking shell, npm ancestor, or unrelated job.
Once the ready application is attached, its handled `Ctrl+C`, `Ctrl+Z`, `SIGINT`, or
`SIGTSTP` closes the session with exit `0` as before; it does not also cancel an outer
preparation owner. Nested input ownership dispatches a control byte only once.

## Optional source preparation

These commands are separate from ordinary rehearsals. Configure `preparation` only after
reviewing [the standalone security contract](standalone-workflow.md).

| Command                                                                | What it does                                                            |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `npx @rehearsal-db/core privacy key`                                   | Preview the owner-only pseudonym-key path.                              |
| `npx @rehearsal-db/core privacy key --write`                           | Create the key once; refuses to replace an existing key.                |
| `npx @rehearsal-db/core source plan`                                   | Preview the exact temporary reader, views, columns, and asset scope.    |
| `npx @rehearsal-db/core source apply --confirm-source-access=<sha256>` | Create managed access, or verify external access without source writes. |
| `npx @rehearsal-db/core baseline refresh`                              | Replace only the baseline from a reviewed source.                       |
| `npx @rehearsal-db/core refresh`                                       | Preview a complete safe refresh of the baseline and local runtime.      |
| Add `--confirm-refresh=<sha256>`                                       | Create the replacement, reset locally, and prune listed old copies.     |
| `npx @rehearsal-db/core source retire`                                 | Preview managed retirement or external local-secret cleanup.            |
| Add `--confirm-source-retirement=<sha256>`                             | Apply that retirement plan and verify the exact object inventory.       |

Source credentials are read from environment variables named in the reviewed source
policy. Never paste a connection string into an argument. `baseline refresh` leaves the
previous active baseline and edited runtime untouched when it fails. It does not reset
the runtime.

Use `refresh` for the normal end-to-end job. It first previews the exact source receipt,
configuration receipts, runtime targets, retention rule, and old generations that may be
removed. After exact confirmation, it builds and verifies a replacement beside the
current baseline, resets the complete local runtime stack, then removes only the listed
old generations. If replacement or runtime verification fails, Rehearsal reactivates the
previous baseline and restores the previous runtime. Source-access retirement remains a
separate approval.

`refresh` gets a new source copy; `reset` restores the copy you already have;
`run` tests pending migrations against that copy.

## Local identity association

For a reviewed Google, GitHub, or email identity, use the guided connection:

```bash
npx @rehearsal-db/core identity connect
```

Rehearsal starts and checks the local runtime, keeps the configured application open,
and waits for an ordinary provider sign-in. It reads only the local Auth database—not
browser cookies, passwords, passkeys, MFA secrets, or session tokens. When exactly one
approved verified identity matches, it stops the owned app, shows a redacted preview,
and offers **Connect my copied account**. One confirmation binds the exact current plan.
After the verified transfer, Rehearsal reopens the app and asks for one sign-out/sign-in
so the application receives fresh role claims.

If the policy declares more than one copied identity, choose one with
`--identity=<reviewed-name>`. The interactive guide presents the reviewed names. A
completed connection is recognized from its local runtime receipt and is not repeated.
Resetting the runtime removes that receipt and requires a fresh review and connection.

For automation or detailed inspection, keep using the explicit commands:

```bash
npx @rehearsal-db/core identity plan --identity=approved-owner
npx @rehearsal-db/core identity claim --identity=approved-owner \
  --confirm-identity=<sha256>
```

The first command shows only hashes and declared reference counts. The second updates
only the reviewed local relational, JSON, Storage-owner, and claim locations in one
transaction. It rejects hosted database URLs, wrong or unverified people, ambiguity, and
stale confirmation digests. When the matcher's variable is unset or holds another email
or provider account ID, the plan is refused with `IDENTITY_MATCH_MISMATCH`
(`configuration_invalid`, exit `2`). Reopen the application and sign in again afterward
to obtain fresh claims. Neither flow bypasses application roles, account blocks, RLS, or
MFA.

If a runtime-policy seed moves with that identity, declare its `identityAssociation` in
the runtime policy. Later `verify` calls then require the transferred row instead of the
obsolete placeholder key.

### Draft the identity policy

Instead of writing the identity policy by hand, draft it from the local sandbox:

```bash
export REHEARSAL_APPROVED_OWNER_EMAIL=<your email>
npx @rehearsal-db/core identity draft --user=<user id> \
  --identity=approved-owner \
  --email-variable=REHEARSAL_APPROVED_OWNER_EMAIL --providers=google
```

The draft holds the chosen copied account, every foreign key in the `public` schema
that points at the Auth user table (with how many rows this account has in each), and a
matcher. The matcher's hash is computed from the environment variable you name; the
email itself is never written or printed. For a provider account ID, use
`--subject-variable=<NAME> --providers=github` instead.

Nothing is written until you add `--write`. The policy goes to the configured
`identityPolicy` file, or to `infrastructure/rehearsal/identity-policy.json` when none is
configured; the output then tells you the configuration line to add. An existing policy
keeps its identities and gains the new one; a name that is already declared is refused.

The draft's refusals are `configuration_invalid` (exit `2`) and write nothing:
`IDENTITY_MATCHER_REQUIRED` when it names neither or both variables,
`IDENTITY_VARIABLE_UNSET` when the variable is not set, `IDENTITY_USER_NOT_FOUND` for a
user that is not an Auth user in the sandbox, and `IDENTITY_NAME_TAKEN` for a declared
name. Before `reset` has created the sandbox, `identity draft` and `identity sign-in`
refuse with `IDENTITY_SANDBOX_MISSING`.

Review the draft before use. Rehearsal cannot discover user IDs inside JSON columns,
file paths, Storage assets, role claims, signup-created rows, a token hook, references
outside `public`, or references that must be kept for audit. Add those by hand as
described in [Identity policy](runtime-policies.md#identity-policy), then check the
result with `identity plan`.

### Sign in as a copied account

When the app has an email and password form, you can sign in locally as a copied
account without a provider, an identity policy or a transfer:

```bash
npx @rehearsal-db/core identity sign-in
npx @rehearsal-db/core identity sign-in --user=<user id>
```

Restore creates a placeholder Auth user for every account the baseline's rows refer to.
The first command lists them; in a terminal it lets you choose one. The second shows
what will change and asks for confirmation. Rehearsal then gives that placeholder a
generated password in the local sandbox and prints its email and password. Scripts
confirm with `--confirm-sign-in=<user id>`; `--json` output never includes the password.

The choice is remembered in the ignored `.rehearsal/secrets/` directory, so every
`reset` applies it again with the same password. `--user=<user id> --remove` takes the
password, the email identity and any open sessions away and forgets the choice.

This is deliberate impersonation on sanitized local data. It works only against the
loopback sandbox database and only on rows that are still restore's placeholders.
Sign-in goes through ordinary local Auth, so RLS, role checks and token hooks apply.
An account with local sign-in turned on cannot also be connected with
`identity connect`; remove local sign-in first.

### Test accounts

List the made-up local accounts declared in the runtime policy:

```bash
npx @rehearsal-db/core identity accounts
```

It prints each account's name, email, user ID, claim names and the two runtime
variables that hold its email and password. Add `--show-passwords` to print the
passwords in the terminal; `--json` output never includes them, and the two options
cannot be combined. Before the first restore the passwords do not exist yet. See
[Test accounts](runtime-policies.md#test-accounts).

## Check and inspect

| Command                                                                                                          | What it does                                                                                     |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `npx @rehearsal-db/core doctor`                                                                                  | Check dependencies, inputs, and safety rules.                                                    |
| `npx @rehearsal-db/core doctor explain`                                                                          | Preview, then send, a request for Claude to [explain the findings](#explaining-doctor-findings). |
| `npx @rehearsal-db/core discover`                                                                                | Explain detected facts, suggestions, and decisions.                                              |
| `npx @rehearsal-db/core support`                                                                                 | Print a privacy-safe report for a support request.                                               |
| `npx @rehearsal-db/core activity`                                                                                | Report whether another Rehearsal operation is active.                                            |
| `npx @rehearsal-db/core environments`                                                                            | Show owned runtimes, live resource use, and Docker capacity.                                     |
| `npx @rehearsal-db/core resources`                                                                               | Browse images, volumes, container references, and cleanup explanations.                          |
| `npx @rehearsal-db/core explain`                                                                                 | Show the exact plan without changing anything.                                                   |
| `npx @rehearsal-db/core run --dry-run`                                                                           | Show the same non-mutating plan.                                                                 |
| `npx @rehearsal-db/core candidates`                                                                              | List pending migrations and their approval digest.                                               |
| `npx @rehearsal-db/core inspect baseline`                                                                        | Show active and retained baseline metadata without row values.                                   |
| `npx @rehearsal-db/core inspect migrations`                                                                      | Classify every historical and candidate migration.                                               |
| `npx @rehearsal-db/core inspect source --target= --native-identity= --source-sha256= --candidate-sha256= --json` | Return an exact reviewed Drizzle source reference.                                               |
| `npx @rehearsal-db/core inspect impact --target=<name>`                                                          | Preview exact aggregate kinds without contacting a database.                                     |
| `npx @rehearsal-db/core measure impact --target=<name> --confirm-candidates=<sha256>`                            | Read bounded aggregates from that current verified sandbox.                                      |
| `npx @rehearsal-db/core status`                                                                                  | Report baseline, candidates, and local runtime state.                                            |
| `npx @rehearsal-db/core result`                                                                                  | Show the saved result of the last run, verify, or reset.                                         |

State-reporting commands accept `--json` for scripts. Scripts should use the JSON fields
and process exit code, not parse human-facing text. With `--json`, the JSON result is the
only output on stdout: progress lines, prompts, and anything `rehearsal.config.mjs` or the
code it imports prints go to stderr.

`explain --json` includes the validated application start, proof, and readiness settings,
the lifecycle modes, and the retained-baseline count. These are safe configuration facts
for editor review; environment-file values and credentials are never included.

The baseline metadata in `explain --json` and `inspect baseline --json` includes
`sourceSchemaSha256`: an exact digest of reviewed source-column metadata, or `null`
when unavailable. Matching row counts or migration histories cannot replace this
receipt. It does not identify complete current runtime DDL or prove schema equivalence.

`inspect baseline --json` includes a `generations` array for the active and retained
immutable copies. Each entry contains only the generation identifier, derived creation
time, active flag, format, aggregate row/table/migration/Storage counts, and migration
cutoff. It never reads or returns database row values, credentials, source URLs, or
environment-file contents. Listing generations does not activate, restore, remove, or
start anything.

### Explaining doctor findings

`doctor explain` is optional and off until you use it. It runs the same checks as
`doctor`, then asks Claude, through the Anthropic API and your own API key, what the
failed checks mean for your database, migration tool and package manager and what to
do next.

```bash
npx @rehearsal-db/core doctor explain
npx @rehearsal-db/core doctor explain --confirm-explain=<digest>
```

It follows the same rules as
[`result explain`](#explaining-a-failed-migration). The first command sends nothing and
prints the destination, the model, the instructions, the exact text and a digest of
all of them. The text is Rehearsal's own report: each failed check's name, finding and
suggested fix, the names of the checks that passed, the operating system and
architecture, the Node.js, npm, Supabase CLI and Docker versions, the detected package
manager, and each environment's database and migration tool. Environments are renamed
`runtime-1`, `runtime-2` and so on. Project files, configuration, environment variable
names and values, credentials and data are never included. Connection strings, JWTs,
bearer tokens and Supabase keys are masked, and paths Rehearsal recognises in its own
findings are replaced with `[path]`. A finding can still name a migration file or a
package, and a two-part relative path without a file extension is not recognised, so
read the preview.

The second command sends that text once, only when `ANTHROPIC_API_KEY` is set and the
digest still matches. It runs the checks again first, so a finding that changed since
the preview changes the digest and the request is refused until you review the new
preview. Rehearsal prints the answer and the tokens used, and runs, saves and changes
nothing: the answer is a suggestion to review. When every check passes there is
nothing to explain and nothing is sent. Unlike `doctor`, the command exits successfully
when the project is not ready. With `--json`, `data.state` is `unavailable` (with
`reason` and `message`), `preview` (with `destination`, `model`, `apiKeyPresent`,
`digest`, `failedCount`, `instructions`, `text` and `confirm`) or `explained` (with
`model`, `answeredBy`, `inputTokens`, `outputTokens` and `explanation`).

### Configuration and stale-environment review

`npx @rehearsal-db/core configuration --json` identifies the exact active config, its source
fingerprint, validated field metadata, and saved named profiles. To validate an edit
without writing it, use `npx @rehearsal-db/core configuration review --proposal=review.json --json`.
The input is a project-local JSON object with `schemaVersion: 1`, the current
`sourceSha256`, and `changes: [{ path: "runtime.displayName", value: "Feature branch" }]`.
Only the listed structured fields are accepted. Core validates the complete proposed
configuration and refuses stale fingerprints; it does not execute proposed commands or
write the configuration. The editor shows the exact source diff and asks before saving.

`npx @rehearsal-db/core stop-stale --json` previews long-running, ownership-proven environments.
Configure `resources.staleAfterSeconds` first. Review active application sessions,
then repeat with `--confirm-stop=FULL_DIGEST` to stop precisely those environments.
Container start/stop times do not prove inactivity. This command retains all database
and Storage contents, volumes, images, baselines, and the shared engine.

### Command capabilities and recorded receipts

Core 2.6+ builds advertising `rehearsalContracts.commandCapabilities: 1` provide:

```bash
npx --no-install @rehearsal-db/core inspect capabilities --json
npx --no-install @rehearsal-db/core inspect capabilities --receipt=.rehearsal/runtime/candidate-receipt.json --json
```

This query needs no project configuration or database tools. It makes no update
request, executes no project code, starts no child process and writes nothing.
Backend requirements, supported scope and observed availability are separate;
runtime availability stays unknown. Success means inspection completed, never
that a rehearsal passed. Only output options and `--receipt` are accepted.

The selected catalog's configuration-dependent rows apply to PostgreSQL and
Supabase, including offline plan and Insights inspection. Supabase CLI is needed
only for Supabase. SQLite uses the separate
[`database capabilities` contract](sqlite.md#requirements); this catalog does not
describe or qualify its embedded-file backend.

`--receipt` selects a project-relative, private regular file on a qualified POSIX
filesystem. Reads are confined and bounded to 2 MiB and 10,000 candidates; links,
unsafe files and unsupported layouts are refused. The current parser accepts only
the legacy PostgreSQL/Supabase SQL receipt layout. Other formats do not gain
support through this query.

Observed receipts report validated recorded target, baseline identity, digest and
count only. Freshness, current-input matches and live state remain unknown; the
legacy receipt has no timestamp. Missing or refused observations expose no path,
filenames, SQL or credentials. Use supported live commands to verify a database.
Native Windows metadata availability does not qualify private receipt filesystems
or database execution.

### Smart project discovery

```bash
npx @rehearsal-db/core discover --json
```

`discover` inspects bounded project metadata and returns three deliberately separate
collections:

- `detected` contains facts supported by project-local files or a read-only runtime
  probe;
- `suggested` contains a confidence level, evidence, and the configuration field that a
  person should review;
- `decisions` contains privacy, security, destructive, or genuinely ambiguous choices
  that Rehearsal refuses to settle automatically.

Without `--json`, `discover` lists each item under Detected, Suggested (with its
confidence and review note) and Your decision (with its question), then the
configuration state and the next command: `setup` when no configuration exists,
`doctor` otherwise.

The result also includes proposed configuration-field states and the detected config
paths. A present JavaScript or TypeScript configuration is reported as
`present_unvalidated`: discovery never imports it just to inspect the project. The
ordinary `doctor` command remains the authority for validating an explicitly selected
configuration.

Discovery reads `package.json`, runtime selector files, lockfile names, known config and
policy filenames, and conventional migration directories. Script names may be returned,
but script bodies are not. It may run `docker info` as a bounded reachability probe; it
never starts Docker, Colima, a database, or an application. It does not read `.env`
files, follow project-file symlinks, inspect private rows, contact a database, or execute
project code. No configuration is written by this command.

Discovery also distinguishes Prisma 8 declarations
and conventional contract or application-space/snapshot directories from Prisma 7
history. It reports `database.prisma8` metadata and a decision to select the
[separate pinned Prisma 8 profile](configuration.md#native-prisma-8-migrations),
rather than suggesting a flat SQL directory or the Prisma 7 adapter.
Custom paths in executable Prisma configuration are not inferred. Contract JSON,
operations, migration hashes and installed SDK compatibility are not validated by
this metadata check. Existing Prisma Migrate 7.10.1 discovery remains available.

To tell which database a migration tool targets, `discover` reads the `provider` in
`prisma/schema.prisma` and the `dialect` and `out` folder in `drizzle.config.*` as text;
it never runs them. For each PostgreSQL migration tool it finds, it also reads the `name`
and `version` of the installed packages' own `package.json` files in `node_modules` and
lists them as a `database.<tool>.packages` fact. When exactly one tool is found and every package is
installed at the supported version, the tool's decision becomes a high-confidence
`postgresql.migrationTool` suggestion, with its migration folder. See
[migration tool detection](configuration.md#migration-tool-detection).

A dbmate, golang-migrate or Flyway folder is listed as a `database.<format>` fact, such
as `database.flyway`. When it is the only tool or format found and a rehearsal would
accept its file names, it becomes a `postgresql.migrationFormat` suggestion with its
folder; otherwise it is a decision that gives the reason. See
[migration format detection](configuration.md#migration-format-detection).

`discover`, setup previews and `doctor` also report versioned `containerEngines`
options for the detected host. The current verified local Docker selection is
preserved automatically. Other installed tools and local contexts are choices,
not proof of vendor compatibility or lower memory use. Alternate daemons are not
contacted. Use a scoped `DOCKER_CONTEXT=your-local-context npx @rehearsal-db/core doctor`
override in macOS/Linux/WSL shells to review another engine without changing the
global context. Changing engines never migrates retained database volumes. See
[engine selection](runtime-lifecycle.md#machine-aware-engine-selection).

For a Supabase target, `doctor` runs `supabase --version` once, with a 10-second
limit, and reports the version and which executable answered, such as
`2.119.0 at node_modules/.bin/supabase` (shown with `--verbose` and in `--json`).
`npm run` and `npx` put the project's
`node_modules/.bin` first on `PATH`, so they can find a different CLI than a direct
call. A failed probe says whether the CLI was not found, did not answer in time, or
exited with an error, with the time it took. The PostgreSQL image check reports
`docker image inspect` the same way.

From Core 2.8.1, `doctor` checks the package manager that setup chose from the project's
lockfile: npm by default, pnpm with `pnpm-lock.yaml`, Yarn with `yarn.lock` and, from
Core 2.13.0, Bun with `bun.lock` or `bun.lockb`. When a project has several of these
lockfiles, the first in that order wins. pnpm, Yarn and Bun pass when their command is on
`PATH`. Otherwise the check fails, names the lockfile and the missing command, and
suggests installing it: `corepack enable` for pnpm and Yarn, or Bun's own installer.

From Core 2.13.0, when the configuration names Prisma 7, Prisma 8, Drizzle or Knex
(or TypeORM, from Core 2.18.0), `doctor` adds a **Migration tool
install** check. It runs the same read-only checks as
`baseline create` and `run`, so `doctor` isn't READY for an install a run would refuse:
Yarn Plug'n'Play, a link Rehearsal doesn't follow, a missing required package or an
unsupported version. The check names the problem and the fix, such as the `yarn add`
command for missing peer dependencies. It installs nothing and loads no tool code. See
[package managers](configuration.md#package-managers).

Inside a Git work tree, `doctor` also checks each target's `.rehearsal` directory with
bounded, read-only `git` commands. When Git tracks files there or does not ignore the
directory, it prints a `!` warning with the fix, and `--json` adds
`data.sourceControl.warnings` entries with `id`, `directory`, `detail` and `remediation`.
File names and contents are never reported. These warnings do not change readiness or the
exit code, and nothing is reported when Git is missing or the project is not in a
repository.

### Machine-readable contract

`--json` returns one JSON object and no decorative terminal output. Successful and
not-ready results use this versioned envelope:

```json
{
  "schemaVersion": 1,
  "rehearsalVersion": "2.4.0",
  "command": "doctor",
  "status": "success",
  "startedAt": "2026-10-09T12:00:00.000Z",
  "durationMs": 12,
  "warnings": [],
  "data": {}
}
```

Treat `schemaVersion`, `command`, `status`, and each command's documented `data` fields
as the interface. Reject an unknown schema version. Do not infer state from prose in a
`data.output` field. `--version --json` is intentionally smaller and returns only
`name` and `version`.

| Exit  | Meaning                                        |
| ----- | ---------------------------------------------- |
| `0`   | Success                                        |
| `1`   | A check completed but the project is not ready |
| `2`   | Invalid configuration                          |
| `3`   | Unsafe environment                             |
| `4`   | Invalid baseline                               |
| `5`   | Baseline checksum mismatch                     |
| `6`   | Candidate migration failure                    |
| `7`   | Migration verification failure                 |
| `8`   | Application proof failure                      |
| `9`   | Runtime dependency failure                     |
| `10`  | Internal failure                               |
| `11`  | Another Rehearsal operation is running here    |
| `130` | A supported mutating operation was cancelled   |

An error result keeps `schemaVersion`, `rehearsalVersion`, and `status: "error"`, then
provides a stable category, code, safe message, suggestions, diagnostic ID, and redacted
context under `error`. Callers should use the category and code for decisions and show
the message and suggestions to people.

Failed migration execution additionally supplies `error.context.migrationFailure`:
schema version `1`, provider (`postgresql` or `supabase`), classification (`syntax`,
`schema`, `constraint`, `permission`, `connectivity`, `timeout_or_cancel`, or `unknown`),
nullable `sqlState`, evidence (`provider_sqlstate`, `unavailable`, or `ambiguous`),
fixed `summary` and fixed `suggestions`. Classification uses recognized native SQLSTATE
envelopes, never SQL-text guessing. Unknown evidence does not establish syntax failure.
Direct manager failures separately name the target in `error.context.target`; raw
SQL, row values, provider DETAIL, absolute paths and connection strings are not
included. When the database tool reports which file failed,
`error.context.failedMigration` holds `target`, `filename`, `sha256` (or `null`), the
file's `position` and `count` within that target's confirmed files (both `null` when it
is not one of them, such as a baseline file), and the reported `statement` or `line`
(the other is `null`). Supabase names the file it was applying and the statement; psql
reports the line. These failures carry no `refused` text, and their first suggestion
names the file to fix. Optional attempted-input metadata is described below; it does
not locate the failing SQL statement. Existing exit codes and `MANAGER_RUN_FAILED` / `MANAGER_MIGRATE_FAILED`
codes are unchanged. If cleanup also fails, the outer failure keeps its existing
category, exit and cleanup warning while retaining the original fixed migration
diagnosis. A diagnosis is not borrowed from a cleanup error, and is not evidence that
cleanup completed.

From Core 2.21.0, a migration file that is still running when
its [120-second budget](runtime-lifecycle.md#postgresql-command-bounds) ends supplies
`error.context.migrationTimeout` instead of `migrationFailure`, because the database
reported no error: schema version `1` and `budgetSeconds`. The category is
`migration_candidate_failure` (exit `6`), or `baseline_invalid` (exit `4`) for one of
the baseline's own files, and the `MANAGER_RUN_FAILED` / `MANAGER_MIGRATE_FAILED` codes
are unchanged. `error.context.failedMigration` names the file as above, with `statement`
and `line` both `null`. The first suggestion names the file to check. This covers plain
SQL, dbmate, golang-migrate and Flyway files on PostgreSQL, and plain SQL, Prisma Migrate
and Drizzle Kit files on MySQL and MariaDB. Core 2.20.0 and older report it as a failed
local command: `runtime_dependency_failure` (exit `9`) from `run`.

When PostgreSQL submits one known migration file, the diagnostic may include a closed
`source` object: schema version `1`, `kind` (`baseline` or `candidate`), `filename`,
`sha256`, nullable `workspaceRelativePath`, `line: null`, `column: null`, and
`evidence: "owned_execution_input"`. The loaded bytes must match the reviewed hash.
This identifies the attempted input, not the exact origin of failing SQL; statements,
functions and included files can fail elsewhere. No statement counting, provider caret,
or batch candidate count is converted into a source position. Baseline snapshot paths
are not exposed; unavailable or ambiguous attribution is omitted, including the
Supabase batch path, whose failed file `failedMigration` names instead. The editor opens a project-local input only after fresh
containment, regular-file, identity and exact-byte checks; a changed file needs manual
review instead of a stale link.

`activity --json` may also provide `data.recentFailures`: up to 20 entries with
`operationId` and the same `diagnostic`, joined to a failed receipt in `data.recent`.
Missing means an older producer; `null` means private history is unavailable; `[]`
means no retained migration diagnosis. These are recent observations, not current
runtime verification. Existing `recent[]` and progress object fields are unchanged,
so older clients can ignore the new top-level projection. The local owner-only history
stores only this fixed safe projection, not arbitrary errors or terminal output.

Invalid positive-integer settings and rejected proposal structure or fields use
`configuration_invalid` with code `CONFIGURATION_INVALID` (exit `2`), including
baseline-retention settings and fields that require manual review. They are not
baseline corruption or internal failures. Review never writes configuration or
executes proposed commands; unexpected faults retain their existing classification.

A wrong or stale source-access confirmation and an executable privacy policy still
marked as a review-required draft also return `configuration_invalid` /
`CONFIGURATION_INVALID` (exit `2`). Review a fresh `source plan` before confirming it;
complete the privacy review before retrying `baseline refresh`. These refusals do not
grant source access, export rows, or replace the current baseline.

A `baseline prepare` or `baseline create` input that does not exist returns
`configuration_invalid` with code `BASELINE_INPUT_INVALID` (exit `2`) and names the
path. For PostgreSQL and Supabase the same applies to an empty path, a path outside the
project and a missing Storage asset file. Nothing is written and the active baseline is
unchanged.

Editor integrations should resolve the project's installed `@rehearsal-db/core`
manifest and its declared `rehearsal` binary. They should not import private package
files, search for a global installation, invoke through a shell, or parse styled output.
Keep each workspace folder isolated, pass an explicit project-relative `--config` when
needed, and run nothing until the workspace is trusted.

Use `discover --json` as the public editor contract for a project profile. Keep evidence
and confidence visible, and require explicit approval before a separate mutating flow
writes any proposed configuration. The presence of a suggestion is never permission to
copy production data, select an identity policy, or clean local resources.

`status --json` reports a `runtimeStatus` object for one target. A multi-target project
reports the same object under every entry in `data.targets`. Clients should read these
fields and ignore the compatibility-only human `output` string:

```json
{
  "schemaVersion": 1,
  "state": "running",
  "reason": null,
  "runtimeTarget": "supabase",
  "projectId": "example-rehearsal",
  "verifiedRuntimeAvailable": true,
  "migrationFailureKept": false,
  "endpoint": {
    "kind": "http",
    "url": "http://127.0.0.1:54321"
  },
  "baselineGenerationId": "20261009T120000Z-example",
  "candidateSha256": "…",
  "candidates": []
}
```

| Runtime state | Meaning                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `running`     | The target is running and its health check passed. A credential-free loopback endpoint is present.   |
| `stopped`     | No target workload is running. Existing local state may still be retained.                           |
| `unavailable` | The shared container engine cannot currently be inspected. Rehearsal does not start it for `status`. |
| `unhealthy`   | Target workloads are running, but the target health check did not pass.                              |

`reason` is respectively `null`, `runtime_not_running`,
`container_engine_unavailable`, or `health_check_failed`. PostgreSQL endpoints contain
only `kind`, loopback `host`, `port`, and database name; credentials are never included.
`verifiedRuntimeAvailable` reports whether a current runtime receipt matches the active
verified baseline. It stays `true` when a prepared runtime is safely stopped, and is
`false` when a client must create or reset the disposable runtime before opening it.
Checking this field never starts Docker or repairs runtime state.
`migrationFailureKept` is `true` while a migration tool's failed or interrupted run
keeps the PostgreSQL, MySQL or MariaDB volume and its failure receipt for review.
`start`, `verify` and `migrate` refuse that sandbox until `reset` recreates it, so
`verifiedRuntimeAvailable` is `false` meanwhile, and the text output says to run
`rehearsal reset`. The field is always `false` for Supabase and SQLite; SQLite reports
a dirty sandbox as `unhealthy` instead. Core 2.22.0 and older leave the field out and
report `verifiedRuntimeAvailable: true` for a kept failure.
[SQLite in Core 2.3.0](sqlite.md) instead negotiates status schema 2
and an `embedded-file` endpoint containing only an opaque binding digest. Its
`running`/`stopped` states describe Rehearsal's file enablement and private path
export, not a database daemon or every application's open connection. Existing
schema-1 PostgreSQL/Supabase meanings remain unchanged.

An unknown status schema version, state, reason, target, remote endpoint, or malformed
digest is rejected before it reaches the public result.

`activity --json` reports a separate privacy-safe operation snapshot. `state` is `idle`,
`busy`, `stale`, or `invalid`. `operation` is `null` for idle and invalid states. For a
busy or stale state it contains the broad operation `kind`, ISO `startedAt` time,
owning `rehearsalVersion`, and `progress` when instrumentation is available. Progress
has schema version 1, an opaque operation ID, overall state, start/update timestamps,
elapsed milliseconds, the current stage or `null`, up to 20 completed stages, and up
to 40 fixed-code events. Stages identify only their phase, reviewed target name,
state, timestamps and duration; `truncated` flags indicate bounded history loss.
The runtime manager is one honest lifecycle stage: restore and migration timings
are not inferred from stdout. Read-only status is not reported as verification.

`recent` contains up to 20 observed terminal operations from the same project's
private temporary cache, oldest first. `[]` means no records were found; `null`
means history was unsafe or unavailable. Current `progress: null` likewise means
unavailable instrumentation, not inactivity or success. Abrupt exits may leave no
completed record. This history is not a durable audit log or task tracker.

It never exposes application output, arbitrary log/error text, or the
PID, arguments, lock path, token, credentials, URLs, or raw lock contents. `activity`
does not remove a stale or malformed lock, stop a process, or mutate runtime resources.
Clients should disable conflicting actions unless the state is `idle`.

### Cancelling a mutation

`run`, `reset`, `migrate`, `measure impact`, confirmed `refresh`, and `open` preparation support
package-owned cancellation, whether typed or chosen in the guide.
Send `SIGINT`, `SIGTERM`, `SIGHUP`, or `SIGTSTP` to the Rehearsal CLI process. Rehearsal
handles repeated delivery as one request, forwards it only to the detached process group
it launched, waits for package rollback and child cleanup, releases the project lock, and
then returns exit `130`. With `--json`, the stable error category is
`operation_cancelled`, the code is `OPERATION_CANCELLED`, and safe context identifies
the first signal.

For PostgreSQL/Supabase `reset` and `migrate`, an interrupted unverified runtime is removed while the
immutable baseline remains available. For `refresh`, Rehearsal shields rollback from the
cancellation request and restores the previous baseline and verified runtime before it
reports cancellation. If `run` is interrupted after its runtime phase has already passed,
the verified local runtime may remain; use `status` and `verify` before retrying. Candidate
digests and confirmation requirements do not change.

These project cancellation paths do not stop Docker itself, signal unrelated processes, prune shared resources,
or delete unrelated volumes. `SIGTSTP` is treated as cancellation and becomes `SIGTERM`
for the owned child group instead of suspending it mid-cleanup. Windows uses direct child
signalling; the detached process-group guarantee is supported on macOS and Linux.
During an interactive cancellable operation, Rehearsal temporarily owns terminal control
input so `Ctrl+C` and `Ctrl+Z` request cleanup without suspending an invoking npm job.
It restores the terminal's previous raw mode and consuming/non-consuming input state
after cleanup. Piped input is not consumed by this shortcut.
For direct or guided `open`, cancellation before the ready attached session returns this same
exit `130` contract, including interruption during runtime preparation or application
readiness. A cancellation during the ready application's handoff stops that owned
application before returning; cleanup failure is not reported as clean cancellation.

`SIGKILL`, host shutdown, and a force-quit cannot produce a result or run cleanup. After
one of those events, clients must not guess: run `activity --json`. A `stale` or `invalid`
state is not permission to delete a lock or runtime. Run `status`, `doctor`, and `verify`,
then let the next reviewed mutation use Rehearsal's existing stale-lock recovery.

Other mutations retain their existing terminal workflow. Explicit `engine stop`
has its own structured cancellation/outcome contract above, so a compatible editor
can execute that specifically approved JSON action without parsing terminal output.

## Clean up disk space

For a selected set of image IDs, use `cleanup --images-only --image-id=sha256:FULL_ID`.
Repeat `--image-id` for multiple images. This selects no baseline generations, runtime
containers, or data volumes. Review the digest, then rerun the identical selection with
`--write --confirm-cleanup=FULL_DIGEST`. In-use, current, outside-policy, and stale
selections are refused. Image sizes are upper-bound estimates because layers may be shared.

Image previews and writes use the selected local engine and scoped Docker configuration.
Confirmation binds the context and endpoint identity plus the daemon ID. If that binding
changes, create a fresh preview before applying cleanup.

`start`, `stop`, and `discard` can select one configured environment with
`--target=primary` or a declared dependent-target name. With no selector, the existing
whole-stack ordering applies. Protected environments refuse data replacement and discard.

Start with a preview:

```bash
npx @rehearsal-db/core cleanup
```

By default, cleanup selects old baseline generations beyond the retention setting in
`rehearsal.config.mjs` and earlier runtimes of this project. Add options to broaden the
preview:

| Command option      | Additional resources considered                                        |
| ------------------- | ---------------------------------------------------------------------- |
| `--include-runtime` | This project's disposable runtime and its database volumes.            |
| `--include-images`  | Older unused Supabase images; the newest image for each service stays. |
| `--write`           | Apply the exact freshly verified preview.                              |
| `--confirm-cleanup` | Full cleanup digest printed by the preview; required with `--write`.   |

A `--write` whose digest is missing, wrong or from an earlier preview is refused with code
`CLEANUP_CONFIRMATION_MISMATCH`. When what the preview selected changes before or during
the cleanup, it stops with `CLEANUP_TARGETS_CHANGED`. Both are `configuration_invalid`
(exit `2`): preview again and confirm with the new digest.

Image cleanup never removes an image used by any running or stopped container and never
runs a global Docker prune. Images may be shared by projects and can be downloaded again,
so they remain excluded unless you explicitly add `--include-images`. Database volumes
belonging to other projects are never included. This follows
[Docker's conservative pruning guidance](https://docs.docker.com/engine/manage-resources/pruning/).

An earlier runtime is a Supabase or PostgreSQL runtime this project started under a
runtime ID its configuration no longer names, for example after `runtime.projectId`
changed. Every start records the runtime ID with the project folder and configuration
file in a private per-machine record, so the runtime stays traceable after that change.
Cleanup lists an earlier runtime only while Docker still holds containers, volumes or
networks with its ownership label, and shows its volume count, size, creation date and
the configuration file that started it. A runtime started from another project folder,
or from a configuration file that still exists outside this configuration, is not
listed, and neither is one last started before Rehearsal kept the record. `--write`
removes the listed resources and their record only if they are unchanged since the
preview.

Without a reachable Docker engine, the preview still covers baseline generations. Its
runtime and earlier-runtime lines then say the project's containers and volumes could
not be inspected, rather than that none exist.

## Common options

| Option                                 | Meaning                                                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `--help`, `-h`                         | Show the installed command reference.                                                           |
| `--version`, `-V`                      | Print the installed package version and exit.                                                   |
| `--json`                               | Return the versioned machine-readable result.                                                   |
| `--verbose`                            | Show more safe detail.                                                                          |
| `--debug`                              | Show the most detail, such as a failed migration's first database error; review before sharing. |
| `--plain`                              | Disable decorative interactive prompts.                                                         |
| `--config=<path>`                      | Use only this config for planning and every runtime action.                                     |
| `--target=<name>`                      | Choose a setup provider or configured runtime target; impact commands require an explicit name. |
| `--confirm-candidates=<digest>`        | Confirm the exact whole-plan candidates for run, migrate or impact measurement.                 |
| `--include-runtime`                    | Include this project's runtime in a cleanup preview.                                            |
| `--include-images`                     | Include older unused Supabase images in a cleanup preview.                                      |
| `--confirm-cleanup=<digest>`           | Confirm the exact cleanup set printed by the preview.                                           |
| `--confirm-source-access=<digest>`     | Confirm one exact temporary source-access plan.                                                 |
| `--confirm-source-retirement=<digest>` | Confirm exact source-access retirement.                                                         |
| `--confirm-refresh=<digest>`           | Confirm an exact refresh, runtime reset, and old-copy removal.                                  |
| `--confirm-engine-stop=<digest>`       | Confirm the unchanged whole-VM shutdown review.                                                 |
| `--identity=<name>`                    | Choose one declared local identity association.                                                 |
| `--confirm-identity=<digest>`          | Confirm that exact local identity plan.                                                         |
| `--show-passwords`                     | With `identity accounts`, print the test-account passwords in the terminal.                     |
| `--user=<user id>`                     | With `identity sign-in` or `identity draft`, choose the copied account.                         |
| `--confirm-sign-in=<user id>`          | Confirm local sign-in for exactly that copied account.                                          |
| `--remove`                             | With `identity sign-in --user=`, turn local sign-in off for that account.                       |
| `--email-variable=<NAME>`              | With `identity draft`, the variable that holds the approved email; only its hash is written.    |
| `--subject-variable=<NAME>`            | With `identity draft`, the variable that holds the provider account ID.                         |
| `--providers=<list>`                   | With `identity draft`, the sign-in providers the matcher accepts, separated by commas.          |
| `--write`                              | Apply a setup, policy, or cleanup preview.                                                      |

Use `npx @rehearsal-db/core --help` to list common commands or add `--verbose` for
the full list. Run `npx @rehearsal-db/core --version` for the installed version.
Add `--json` when a script also needs the package name.

Options that take a value are written as `--name=value`, with no space. A mistyped command
or option exits with code 2 and suggests the closest supported one, or the subcommands a
word such as `inspect` needs, instead of printing the whole help.

When a project has more than one config, pass `--config=<path>` on every command for the
non-default one. Rehearsal keeps that exact config selected through status, run, reset,
start, migrate, verify, stop, discard, and cleanup; it will not fall back to
`rehearsal.config.mjs` during a runtime action.

When the selected config declares `dependentTargets`, the ordinary `doctor`, `explain`,
`candidates`, `run`, `start`, `migrate`, `reset`, `status`, `verify`, `stop`, `discard`,
and `cleanup` commands cover the complete runtime stack. Candidate and cleanup changes
use one combined digest, so automation approves the exact cross-target set.
`inspect migrations` still lists the primary target only: its `candidateSha256` covers
that target, and its `combinedCandidateSha256` is the digest `run --confirm-candidates`
takes, or `null` while a target cannot be inspected; `candidates` then reports why.

## Migration review

For editor-style review, `npx @rehearsal-db/core inspect plan --json` returns a bounded,
versioned migration history with required predecessor links, statuses, warnings, and
the exact complete candidate digest. Filters never change the required ordered suffix;
Rehearsal does not infer SQL safety from filenames.

### Static Migration Insights

In a core build advertising `rehearsalContracts.migrationInsights: 1`, run
`npx --no-install @rehearsal-db/core inspect insights --json` to inspect pending SQL without
starting an engine, connecting to a database, running application commands or changing
files. This additive contract, introduced in core 1.2.0, does not change
`inspect plan` version 1. Older releases without the capability do not provide it.

The normal version-1 command envelope contains `data.schemaVersion: 1`, the exact
complete `candidateSha256`, candidate count, aggregate verdict and per-target entries.
Each entry binds its version, filename, SHA-256 and nullable safe workspace-relative
path to fixed findings. Findings expose only a rule, severity, one-based line and
UTF-16 column, fixed summary and suggestion—never SQL snippets, object names or row
values. Locations identify the static construct, not the origin of a later provider
error. Refresh after editing; editor navigation must recheck the source hash.

Rules flag table/column removal, truncation, UPDATE/DELETE without an outer WHERE,
NOT NULL requirements, new constraints and recognized CASCADE clauses. Comments,
strings, quoted identifiers and routine bodies are not reinterpreted as executable
statements. CTE mutations are considered separately from the outer statement.

Verdicts are `static_warnings`, `no_detected_warning`, and `unknown`.
**No detected warning does not mean safe, syntactically valid or database-verified.**
Coverage describes recognized lexical rules only. Unsupported statements, malformed
lexical input, runtime-dependent plain-string escaping and bounded/truncated analysis
remain unknown. A file can retain a warning while its overall coverage is unknown.
This is not a full PostgreSQL parser or a predictor of row loss, constraint compliance,
locks, rollback, permissions, production performance or external effects. Use the
ordinary reviewed rehearsal and application proof for actual behavior.

Input is limited to 10,000 SQL files across targets, 10,000 directory entries per
migration directory (including non-SQL entries), 1,000 pending candidates, 2 MiB per
file and 16 MiB total. Lexical analysis is bounded to 20,000 tokens and depth
128 per file; findings are bounded to 1,000 per file and 5,000 total. Exceeded
lexical/finding bounds produce incomplete coverage rather than a safety verdict.
The CLI and these essential safety warnings remain free.

A `migrationDirectory` may pass through one symbolic link: a Rehearsal baseline's own
`.rehearsal/current` link, as when a dependent target reads the migrations stored in
another baseline. Insights follows it only when it points to `generations/<id>` beside
it, that generation is a real folder, and its `baseline-manifest.json` names the same
generation. Any other symbolic link, a path outside the project, an unsafe filename, a
file that is not a regular file, invalid UTF-8, an exceeded input limit or input that
changes while it is read refuses inspection. The refusal names the file or folder
relative to the project and its target, and JSON gives the failed check in
`error.context.rule`: `path_alias`, `outside_project`, `missing`, `not_a_folder`,
`unsafe_filename`, `not_regular_file`, `file_limit`, `file_size_limit`,
`total_size_limit`, `changed_during_read`, `not_utf8`, `unreadable` or
`invalid_migration_set`. Human output shows the same values on its `Context:` line.
`--debug` adds the specific check as the cause, such as which link was not
Rehearsal's. Refusals never include SQL.

### Current-sandbox data impact

A build advertising `rehearsalContracts.migrationImpact: 1` adds two free,
optional commands, introduced in core 1.2.0. Check the installed capability rather
than assuming an older release provides them. It does not change migration-plan v1,
static Insights, failure diagnosis, or the gates for `run` and `migrate`.

```bash
npx --no-install @rehearsal-db/core inspect impact --target=primary --json
npx --no-install @rehearsal-db/core measure impact --target=primary \
  --confirm-candidates=<whole-plan-sha256-from-the-preview> --json
```

Both commands require an explicit configured target name, even for `primary`.
`inspect impact` reads the reviewed project inputs only: it does not contact a
database, start an engine, run SQL, apply migrations, or change files. Its preview
binds planned aggregate kinds to the exact whole-project candidate digest, selected
target, baseline generation, and each candidate filename and hash. In a multi-target
project, confirmation still uses the **whole-plan** digest, not the selected target's
digest. Editing any target's pending migrations requires a fresh preview.

`measure impact` requires that exact confirmation and an already-running, verified,
ownership-proven disposable local sandbox. It refuses an unavailable, stale or
unmanaged runtime rather than starting, repairing or resetting it. The existing
project-operation lock prevents a concurrent Rehearsal mutation; operation lock files
and bounded local activity history may be written. A bounded read-only catalog
preflight retains eligible relation identities. The counts then use one
`REPEATABLE READ READ ONLY` transaction, which is rolled back after the counts.
Neither command executes pending migrations or application commands.
Measurements use the selected local sandbox's administrative connection, not the
application's role. They inspect stored data, not application permissions; RLS-enabled
or otherwise unsupported objects remain unknown. No application grants are changed.

Before the count snapshot, Rehearsal locks eligible measured relations in a fixed
order with `SHARE ROW EXCLUSIVE`. These locks temporarily block writers and
index/statistics/schema changes on that disposable sandbox; ordinary readers can
continue. They use the same 1-second lock wait and remaining total budget. Name
lookup also holds a bounded `SHARE` lock on the selected database's namespace
catalog to prevent concurrent schema renames; this temporarily blocks schema
catalog changes across that database and requires sufficient local privileges.
A relation name swapped to a view between preflight and locking may transiently lock that view's
dependencies inside the selected sandbox, but the retained-identity/type check
refuses its counts without executing the view query. This is not atomic name
resolution or protection against a compromised PostgreSQL server/catalog.
See PostgreSQL's [locking behavior](https://www.postgresql.org/docs/17/sql-lock.html).

The narrow recognizer supports simple, schema-qualified, unquoted SQL forms for:

| Recognized change                                               | Aggregate on the current sandbox                        |
| --------------------------------------------------------------- | ------------------------------------------------------- |
| Drop a table, truncate one table, or delete without a predicate | Row count                                               |
| Drop one column                                                 | Rows whose current column is not NULL                   |
| Set one column NOT NULL                                         | Rows whose current column is NULL                       |
| Add a simple UNIQUE constraint                                  | Rows in non-NULL duplicate groups, not only excess rows |
| Add a simple FOREIGN KEY with MATCH SIMPLE semantics            | Non-NULL referencing rows with no match                 |

Measurements require PostgreSQL 17 or newer with server-side transaction deadlines,
ordinary non-inherited, non-partitioned heap tables without RLS, and supported built-in
column/operator semantics. Older or unsupported server semantics remain unknown;
Rehearsal never upgrades a database to obtain counts. Quoted identifiers, CHECK constraints,
UPDATE, predicates, CASCADE, expressions, routines, custom types/operators and other
unsupported forms remain unknown. The recognizer is not a PostgreSQL parser. A table
created or a column changed by an earlier pending migration is **not** simulated: all
counts describe the same current snapshot before any pending migration. Row counts
do not measure cascade, trigger or external effects, prove constraint validity, or
predict production locking, performance, data loss or safety.

The version-1 result includes the exact candidate/target bindings, `mode`
(`preview` or `measurement`), `measurementStatus`, nullable snapshot time and runtime
identity hash, per-file coverage/unknown reasons, and fixed operation/metric kinds
with lexical locations. Public counts are decimal **strings**, including `"0"`;
`null` means unavailable, never zero. No SQL, database object names or row contents
are returned. `planned` preview status may contain unsupported input and is not
measurement evidence. Measurement status is `measured`, `partial`, `unknown`, or
`not_required`. Partial or unknown measurement returns envelope `status: "not_ready"`
and exit `1`, retaining only the available evidence; neither a successful envelope
nor zero counts is a safety verdict.

The same bounded migration-input rules as static Insights apply. A review plans at
most 100 aggregates. Measurement uses a 1-second lock timeout, 5-second statement
timeout, 30-second total budget, 128 KiB output limit and 256 KiB generated-script
limit. The server transaction budget is reduced after runtime identity checks and
catalog preflight; it is never increased to compensate for a slow check.
Lock/statement/budget failures remain unknown instead of returning guessed counts.
Client cancellation is not by itself proof of immediate server-backend termination;
server-side deadlines additionally bound owned query/transaction lifetime.
Package-owned cancellation supports the ordinary cancellation signals,
releases the project lock and returns exit `130`; it does not reset or discard data.
Older editor versions may refuse the new `measure impact` operation kind in current
activity or retained history. This source command does not itself update the editor;
use the CLI or update to a compatible editor.
Continue to use the normal reviewed rehearsal and application proof for actual
migration behavior.

### Production-risk review with Claude

`candidates review` is optional and off until you use it. A rehearsal shows that the
pending migrations apply to a copy of your database. It cannot show what the same SQL
does to a large, busy production database. This command asks Claude, through the
Anthropic API and your own API key, to read the pending migrations for those risks:
blocking locks, table rewrites, index builds that block writes, dropped or altered
data, constraints existing rows may violate, missing backfills, ordering problems and
steps that cannot be undone.

```bash
npx @rehearsal-db/core candidates review
npx @rehearsal-db/core candidates review --confirm-review=<digest>
```

It follows the same rules as
[`result explain`](#explaining-a-failed-migration). The first command sends nothing and
prints the destination, the model, the instructions, the exact text and a digest of
all of them. The text is the pending migrations' filenames and full SQL, in the order
a run applies them, with each file's target named when there is more than one. Table
rows, baseline data, credentials, environment values, paths, the existing schema and
database tool output are never included. Connection strings, JWTs, bearer tokens and
Supabase keys found in the files are masked first; anything else in them is sent as
written, so read the preview.

The second command sends that text once, only when `ANTHROPIC_API_KEY` is set and the
digest still matches. Editing a file, adding a migration or choosing another model
changes the digest. Rehearsal prints the answer and the tokens used, and saves, changes
and blocks nothing: `run` behaves the same whatever the review says. The model does not
see your schema, table sizes or database version, so treat each finding as something to
check, not a verdict. This is separate from the deterministic
[Static Migration Insights](#static-migration-insights), which need no key and send
nothing.

Each file must still match the digest `candidates` reports for it. A review is
unavailable when nothing is pending, a file is missing or changed, there are more than
50 pending files, or they are larger than 256 KiB together. `REHEARSAL_EXPLAIN_MODEL`
selects another Claude model, as for `result explain`. With `--json`, `data.state` is
`unavailable` (with `reason` and `message`), `preview` (with `candidateSha256`,
`destination`, `model`, `apiKeyPresent`, `digest`, `fileCount`, `instructions`, `text`
and `confirm`) or `reviewed` (with `candidateSha256`, `model`, `answeredBy`,
`inputTokens`, `outputTokens` and `review`).

### Draft proof checks with Claude

`candidates proofs` is optional and off until you use it. A rehearsal is only as good as
its proofs, and writing a proof for each schema change is the step that is easiest to
skip. This command asks Claude, through the Anthropic API and your own API key, to draft
read-only SQL checks for the pending migrations: queries your proof script can run
against the rehearsed copy to show that each migration did what it was meant to do.

```bash
npx @rehearsal-db/core candidates proofs
npx @rehearsal-db/core candidates proofs --confirm-proofs=<digest>
```

It follows the same rules as [`candidates review`](#production-risk-review-with-claude).
The first command sends nothing and prints the destination, the model, the instructions,
the exact text and a digest of all of them. The text is the pending migrations'
filenames and full SQL, in the order a run applies them, and the database engine of each
target, with each file's target named when there is more than one. Table rows, baseline
data, credentials, environment values, paths, the existing schema and database tool
output are never included. Connection strings, JWTs, bearer tokens and Supabase keys
found in the files are masked first; anything else in them is sent as written, so read
the preview.

The second command sends that text once, only when `ANTHROPIC_API_KEY` is set and the
digest still matches. Rehearsal prints the draft and the tokens used. It adds nothing to
your configuration, writes no file and runs no check. Review and edit each check, then
add the ones you keep to the script your `proofCommand` runs. The model sees only the
migrations, so a check can name a column or value your schema does not have.

The limits and `REHEARSAL_EXPLAIN_MODEL` work as they do for `candidates review`. With
`--json`, `data.state` is `unavailable` (with `reason` and `message`), `preview` (with
`candidateSha256`, `destination`, `model`, `apiKeyPresent`, `digest`, `fileCount`,
`instructions`, `text` and `confirm`) or `drafted` (with `candidateSha256`, `digest`,
`model`, `answeredBy`, `inputTokens`, `outputTokens` and `draft`).

## Native Drizzle review and exact source references

Core 2.2 builds advertising `rehearsalContracts.drizzleMigrations: 1`
use explicit `{kind:"drizzle",idx,when,tag}` identities in `inspect migrations`,
`inspect plan` and static `inspect insights`. They do not manufacture timestamp-file
versions. Drizzle inspection/review targets also return `baselineHistorySha256`,
matching `inspect baseline.migrationHistorySha256`, and
`baselinePrefixVerification: "exact-native-semantic-prefix"`. A successful review
has checked the complete baseline semantic entry prefix and SQL hashes against
current native source. Historical producer journal/toolchain hashes need not equal
an appended current journal or a newly reviewed execution toolchain; compare the
historical baseline identity and pinned tool/provider contract separately.

Resolve a selected current review row with explicit identity and checksums:

```sh
npx --no-install @rehearsal-db/core inspect source --target=primary --native-identity='{"kind":"drizzle","idx":2,"when":1720000002000,"tag":"m_pending"}' --source-sha256=FILE_SHA256 --candidate-sha256=ROOT_REVIEW_SHA256 --json
```

`--config=PROJECT_CONFIG` selects the owning primary configuration as usual.
`--candidate-sha256` is the **root** `inspect plan` digest, including a combined
stack digest when applicable. `--source-sha256` is that exact row's SHA-256.
The command supports represented history and candidates. It accepts no caller
filesystem path. Malformed identities, unknown targets, changed checksums/digests,
unsafe paths or symlinks are refused. The bounded native inventory is rechecked
after the installed-toolchain observation. No SDK command, SQL, engine startup or
database connection is involved.

The ordinary CLI JSON envelope's `data` is a closed source reference with exactly
these ten properties:

```json
{
  "schemaVersion": 2,
  "evidence": "reviewed_source_input",
  "target": "primary",
  "candidateSha256": "ROOT_REVIEW_SHA256",
  "nativeIdentity": {
    "kind": "drizzle",
    "idx": 2,
    "when": 1720000002000,
    "tag": "m_pending"
  },
  "filename": "m_pending.sql",
  "sha256": "FILE_SHA256",
  "workspaceRelativePath": "drizzle/m_pending.sql",
  "line": null,
  "column": null
}
```

Checksums are lowercase 64-character SHA-256 values. The initial endpoint provides
file-top navigation only. A reference describes reviewed source input; it does
not attribute an SDK failure, infer a failed statement or include SQL text. It is a
point-in-time observation, not a file lock: consumers must preserve their existing
workspace confinement, current-hash and unsaved-document checks. Legacy attempted
execution source frames remain schema 1 and retain their separate meaning.

Drizzle static Insights retains its existing schema-1 envelope, limits, findings
and safety fields; native entries replace `version` with `nativeIdentity` and keep
flat filename/hash/workspace-relative-path fields. Findings retain actual bounded
lexical line/column observations. No nested source-reference field is added.
This is a static warning capability, not SQL validity, physical schema drift,
provider conformance or permission to execute a source. The native runtime and
installed SDK qualification boundary remains in the
[configuration owner](configuration.md#native-drizzle-migrations).

### Reviewed Knex source inputs

Core 2.10.0 and later advertise `knexMigrations: 1` separately. Its `inspect
plan` rows use `{kind:"knex",name:"FILE.cjs"}` identities, IDs such as
`primary:knex:FILE.cjs` and no invented timestamp/version. The migration tool binding
includes the complete reviewed `codeFiles` receipts, bundle/toolchain/isolation
hashes and `historicalFileChecksums:"unavailable"`. Baseline-prefix evidence is
`baselinePrefixVerification:"exact-reviewed-code-prefix"` with the immutable
`baselineHistorySha256`; it does not attest originally applied bytes.

Use the same read-only `inspect source --target=NAME --native-identity=JSON
--source-sha256=SHA --candidate-sha256=WHOLE_PLAN_SHA --json` command with that exact
Knex identity. Its closed schema-2 reference has the same fields and reviewed-input
meaning as Drizzle, a confined `.cjs` workspace path, and null line/column. Stale
identities, hashes, whole-plan consent, caller paths and symlinks refuse without
executing migration code or contacting an engine. SQL Insights/impact analysis does
not analyze or execute JavaScript; failed native execution does not invent SQL-file
or statement attribution. Read the
[Knex configuration boundary](configuration.md#native-knex-migrations)
for required versions, isolation limits and exact-release qualification scope.

### Reviewed TypeORM source inputs

From Core 2.18.0, Core advertises `typeormMigrations: 1`.
TypeORM rows follow the Knex shape with `{kind:"typeorm",name:"FILE.js"}` identities and
IDs such as `primary:typeorm:FILE.js`, the same `historicalFileChecksums:"unavailable"`
binding fields and `baselinePrefixVerification:"exact-reviewed-code-prefix"`.
`inspect source` accepts that identity with the same refusals. Read the
[TypeORM configuration boundary](configuration.md#native-typeorm-migrations) for
versions, loading rules and limits.

## Participating local workloads

Core 1.3.0 and later builds advertising `rehearsalContracts.workloadQueue: 1` support
`npx --no-install @rehearsal-db/core workloads --json`. This read-only command needs no
project configuration or Docker. Its version-1 `data` lists lifecycle ticket IDs,
commands, PIDs, phases (`choosing`, `queued`, `held`), owner liveness and creation
times. It reports `capacity: "not-measured"`: this is cooperative admission, not
a claim about spare host/VM memory. Project paths, migration SQL and credentials
are not included. Enable participation with
[`resources.workloadQueue`](configuration.md#resource-review-policies).

A dead holder blocks new admission until explicitly reviewed. Confirm its owned
commands and descendants have ended before running
`npx --no-install @rehearsal-db/core workloads recover --confirm-workloads=<recoveryDigest>`.
The exact inspection digest binds only the dead held records; changed records,
missing confirmation and live owners refuse recovery. This operation clears local
queue metadata only. It does not stop processes/containers or alter databases.
Waiting requests can be cancelled; expiry never steals a live holder. Read-only
inspection does not clean stale records or create state directories.
Explicit VM shutdown participates as `engine-stop` in this same queue. Older
clients that do not recognize this ticket refuse admission; they must not remove it.

## Engine status and reviewed VM shutdown

Builds advertising `rehearsalContracts.containerEngineLifecycle: 1` provide:

```bash
npx --no-install @rehearsal-db/core engine status --json
npx --no-install @rehearsal-db/core engine stop --json
npx --no-install @rehearsal-db/core engine stop --confirm-engine-stop=<consentDigest> --json
```

The first command observes the selected local Docker engine and the default
Colima profile separately. The second previews whole-VM impact without stopping
anything; `--write` alone does not apply it, and `--dry-run` always remains a
preview even with confirmation. `--target` is refused because it cannot limit a
whole-VM shutdown to one project target. Only the exact confirmation applies
a fresh, unchanged review. These commands do not load project configuration or
create a project operation lock. See the [VM shutdown policy](runtime-lifecycle.md#shut-down-the-vm-explicitly)
for qualified backends, shared-workload checks and preservation boundaries.

Version-1 status `data` contains `selected` (nullable context, endpoint identity,
daemon ID and `running`, `unavailable`, `unknown` or `unsupported-host` state),
`colimaDefault` (profile `default`, independent state, `shutdownSupported` and
fixed `reason`), and `safety`. A failed daemon probe does not prove a VM stopped.
Colima can remove its Docker context when it stops; a subsequent default Docker
selection is not inferred to be Colima. When the `docker` or `colima` command is not
on `PATH`, the readable status and preview say so, and status adds how to install an
engine; the JSON keeps the same states and reasons. When other Rehearsal work blocks a
shutdown (`coordination-active`), the readable preview and result list each command in
progress with its process ID, and say when that process has already exited; the JSON
keeps the same fields.

Preview `data` contains `schemaVersion: 1`, `action: "engine-stop"`, `state`
(`review-required`, `already-stopped`, `unsupported` or `blocked`), fixed `reason`,
nullable `consentDigest`, nullable `engine` identity, nullable `impact` and
`safety`. Available impact lists exact container IDs, names, states, restart
counts and start/finish times, plus the running count. Unknown impact is `null`,
not zero. Read-only observations and previews return envelope `success` and
exit `0`; that means inspection completed, not that a VM was stopped.

Apply returns structured `data` even for an unsuccessful outcome: schema version
`1`, `status` (`stopped`, `already-stopped`, `refused`, `failed`, `cancelled` or
`unknown`), fixed `reason`, nullable reviewed `engine`, `confirmed` flags
`profileStopped` and `vmProcessAbsent`, nullable `selectionAfter`, and `safety`.
Only a stopped outcome with both confirmation flags true returns envelope
`success` and exit `0`. An already-stopped profile without a previous captured
process binding returns `not_ready` and exit `1`; it does not fabricate a process
exit or memory-release result. Other unconfirmed outcomes return `error` and
exit `1`; cancellation before dispatch returns exit `130`.

The closed reason codes are `ready`, `profile-stopped`, `unsupported-host`,
`selection-unverified`, `daemon-unavailable`, `backend-unqualified`,
`profile-unavailable`, `ownership-unverified`, `coordination-active`,
`coordination-unavailable`, `review-changed`, `confirmation-required`,
`cancelled-before-dispatch`, `cancelled-after-dispatch`, `shutdown-unconfirmed`,
`shutdown-command-failed`, and `shutdown-confirmed`.

The safety fields are `globalContextSwitchRequested: false`,
`dataDeletionRequested: false`, `forceRequested: false`, and
`enginesStarted: false`. They describe requested actions, not a promise that the
backend leaves Docker's selected context unchanged. No raw endpoints, home paths,
SQL, credentials or process arguments are returned. Cancellation after dispatch
can leave shutdown in progress: an `unknown` outcome needs fresh inspection,
not an automatic retry. Exit `0` alone is never a memory-release measurement.

## Completed container retirement

Builds advertising `rehearsalContracts.containerRetirement: 1` provide container-only
retirement through `cleanup containers` and the public
`@rehearsal-db/core/resource-lifecycle` export. PostgreSQL `stop` uses it automatically,
with a private receipt that lets `start` reconstruct the container around its retained
volume. Use ordinary `stop` for a resumable configured PostgreSQL runtime.

For separately owned completed container helpers, supply a versioned claims file:

```json
{
  "schemaVersion": 1,
  "claims": [
    {
      "fullId": "<exact full 64-character container ID>",
      "expectedLabels": { "com.docker.compose.project": "my-completed-test" },
      "completedDisposable": true
    }
  ]
}
```

```bash
npx --no-install @rehearsal-db/core cleanup containers --proposal=completed-containers.json --json
npx --no-install @rehearsal-db/core cleanup containers --proposal=completed-containers.json \
  --write --confirm-cleanup=<consentDigest-from-preview> --json
```

Declare completion only after checking the owning session and preserving any required
container writable-layer files and diagnostics. A stopped container is not proof of
completion. The generic API preserves named Docker volumes and bind-mounted files and
removes anonymous volumes with the container; its caller owns the application's
reconstruction procedure. It does not create a PostgreSQL resume
receipt for an arbitrary manually adopted container. Existing private runtime markers,
credentials and recovery receipts must remain available.

The preview pins exact IDs, labels, mounted volume identities and local daemon, and
refuses a container that mounts another container's volumes. Apply rechecks them and
uses non-forced container removal, which takes the container's anonymous volumes with
it and keeps named volumes. Inspect
each outcome on failure; unknown preservation is never reported as success. This does
not remove shared images, retained databases or foreign workloads. See the
[owning lifecycle policy](runtime-lifecycle.md#completed-container-retirement).

## Verified baseline sizing

Builds advertising `rehearsalContracts.baselineSizing: 1` provide
`npx --no-install @rehearsal-db/core inspect sizing --json`. This verifies the active
immutable baseline and reports its complete sanitized row count, byte sizes and
available representative-shape evidence. It starts no engine and writes no files.
Missing source counts or shape evidence remain unknown; a small baseline is not
proof of production fidelity or runtime performance. See
[baseline sizing and COPY reuse](configuration.md#verified-copy-encoding-reuse-and-baseline-sizing).
