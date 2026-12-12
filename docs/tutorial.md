# Safe hands-on tutorial

This tutorial runs a complete PostgreSQL rehearsal in a temporary fictional project. It
does not use your application, production data, or a hosted database. For a quicker look
that needs no clone or Docker, run `npx @rehearsal-db/core try` first
([how it works](commands.md#try-a-sample-rehearsal)).

Allow about ten minutes after downloading the database image. You need Git, Node.js 22,
24, or 26, npm, and a running Docker-compatible engine. Node.js 24 LTS is recommended.

## 1. Prepare Rehearsal

If you do not already have this repository, clone it:

```bash
git clone https://github.com/Ddupasquier/rehearsal-db.git
cd rehearsal-db
```

Then run:

```bash
npm ci --ignore-scripts
npm run build
docker pull postgres:17-alpine
```

If you already have this repository open, use that checkout. The build prepares its
local package for the temporary project. Downloading the database image is explicit;
Rehearsal will not download it for you.

## 2. Make a temporary project

From the Rehearsal repository root, run this block:

```bash
rehearsal_repo=$PWD
tutorial_dir=$(mktemp -d)
cp -R tests/fixtures/postgresql-project "$tutorial_dir/app"
cd "$tutorial_dir/app"
npm install --ignore-scripts --no-save --install-links "$rehearsal_repo"
```

`--install-links` installs a local package copy in this temporary project instead of
linking to the separate source checkout. Both the CLI and VS Code can use this copy;
the extension deliberately refuses a package that resolves outside the project or its
containing Git repository. Installation does not start or change a database.

The temporary project contains:

- one historical migration that creates a `widgets` table;
- one candidate migration that adds a `description` column;
- one synthetic row;
- a reviewed sanitization policy;
- an application proof that checks the migrated database.

The fixture uses runtime ID `rehearsal-postgresql-fixture` and PostgreSQL port `59422`.
Run only one copy at a time, or choose a distinct `runtime.projectId` and free
`runtime.databasePort` in `rehearsal.config.mjs` before continuing. Rehearsal will not
replace another listener.
On Windows, use the [WSL 2 Linux workspace](getting-started.md#windows-use-a-wsl-2-linux-workspace).
For a reserved or occupied port, use [port troubleshooting](troubleshooting.md#a-port-is-already-in-use-or-cannot-be-bound)
and choose a free dedicated port; do not stop unrelated services or remove reservations.
This is a database-only example, not a browser application.

## 3. Create the baseline

Open the guide:

```bash
npx --no-install @rehearsal-db/core
```

The project begins at Stage 3 of 4. Choose **Create the baseline**. Accept the detected
record and ledger files, review the summary, then confirm creation.

The project should advance to Stage 4 of 4 with every item checked.

## 4. Run the migration

Choose **Run a rehearsal**. The guide should show exactly one candidate:

```text
20260101000100_add_widget_description.sql
```

Confirm it. Rehearsal creates a loopback-only PostgreSQL container, restores the baseline,
applies the candidate, and runs the fixture proof.

Success ends with the fixture's project-proof message. Here, the configured proof
checks the migrated database; it does not start a browser application. The
default lifecycle stops the database after the run while preserving its data. Continue
with the deliberate failure below. To check the retained database separately, use
`npx --no-install @rehearsal-db/core start`, then `npx --no-install @rehearsal-db/core verify`.

## 5. Break a migration on existing data

This is the useful failure: the SQL is valid, but the synthetic row's new `description`
is NULL. Making that column required would work on an empty table and fail on this row.

Exit the guide. From the temporary app directory, copy the deliberately unsafe example
into a **new, unapplied** candidate:

```bash
cp demo/require-description.sql database/migrations/20260101000200_require_widget_description.sql
npx --no-install @rehearsal-db/core
```

Choose **Run a rehearsal** again. Review the two candidates, including the new
`20260101000200_require_widget_description.sql`, and confirm the exact plan.
The expected result is a failure, not a successful rehearsal:

```text
Migration SQLSTATE: 23502.
Rows do not satisfy a NOT NULL requirement.
```

The failure's first line names `20260101000200_require_widget_description.sql`, the
line psql reported for the failing statement and the file's place among the two
candidates. The safe explanation recommends reviewing NULL values and backfilling
incompatible rows. SQL and provider row details remain private. A constraint failure
is **not** a syntax error: PostgreSQL reported that the data violates the requirement.

Rehearsal must not report the failed runtime as trusted. Its owned failure cleanup may
remove the disposable runtime; a cleanup warning means resources may remain. The
immutable baseline remains available. Do not infer a transaction rollback or preserved
sandbox edits from a failure message alone. No production database is involved.

## 6. Fix it, review again, and pass

Exit the guide. Replace **only this new, never-successfully-applied tutorial candidate**
with its data-preserving fix:

```bash
cp demo/backfill-and-require-description.sql database/migrations/20260101000200_require_widget_description.sql
npx --no-install @rehearsal-db/core
```

The fix first fills missing descriptions with a synthetic value, then enforces NOT NULL.
Choose **Run a rehearsal**, review the changed candidate and its **new digest**, and
confirm again. Rehearsal restores the same baseline and applies the corrected plan.
The application proof should now pass. Do not reuse an earlier confirmation or alter a
historical migration that was already deployed; real deployed history needs a forward
migration instead.

## 7. Continue in VS Code, or verify from the terminal

To continue in the editor, leave the guide, open this temporary `app` folder in VS Code,
and install [Rehearsal DB](vscode.md). On Windows, open the folder through **Remote -
WSL**, not in a native Windows extension host. Trust only this project after reviewing
its files, then choose **Rehearsal: Open Dashboard**. Refresh if the dashboard was
already open. Opening or refreshing the dashboard performs read-only inspection; it
does not rerun the rehearsal or reset its database.

If the editor reports an external package link, repeat the local-copy install in step 2
from this temporary `app` directory, then refresh. A copy does not track later source
edits. Do not bypass containment checks or reset the baseline, config or database to
repair an installation.

## 8. Verify and clean up

Exit the guide, then run:

```bash
npx --no-install @rehearsal-db/core status
npx --no-install @rehearsal-db/core start
npx --no-install @rehearsal-db/core verify
npx --no-install @rehearsal-db/core reset
npx --no-install @rehearsal-db/core stop
npx --no-install @rehearsal-db/core discard
```

`discard` removes only the labeled tutorial container and volume. The temporary project
directory remains on disk and can be deleted when you no longer need it.

## What you proved

You saw valid SQL fail against existing data, used a safe database explanation to fix
the unapplied migration, reviewed the changed plan, and proved the correction against
the same baseline. Rehearsal verified the result and cleaned up only its own runtime.

Next, follow [Getting started](getting-started.md) in your own project. Start with synthetic
rows until the workflow and application proof are reliable.

## Supabase check

For automated synthetic Supabase and PostgreSQL fixture checks, follow
[Contributing](https://github.com/Ddupasquier/rehearsal-db/blob/main/CONTRIBUTING.md).
They are contributor checks, separate from this tutorial.
