# Fix a migration that fails on existing rows

In this hands-on PostgreSQL tutorial, you'll watch a migration fail on existing
rows, fix it and run it again. Allow about ten minutes after building Core from
source and downloading the Docker image. You'll work in a temporary example project
with fictional data. You don't need access to your own database.

For a quick demo without Git or Docker, use the [SQLite sample](commands.md#try-a-sample-rehearsal).
It needs a [supported Node.js 24 or 26 build](sqlite.md#requirements), `lsof` and
`ps`. With those installed, run `npx @rehearsal-db/core try`.

New to the words? The [glossary](glossary.md) explains baseline, candidate, proof and
sandbox in plain language.

## What you need

- Git
- Node.js 22, 24 or 26 with npm (Node.js 24 is recommended)
- Docker, or another Docker-compatible app, running

On Windows, work inside the [WSL 2 Linux workspace](getting-started.md#windows-use-a-wsl-2-linux-workspace).

## 1. Get Rehearsal ready

Clone the Rehearsal repository, unless you already have it:

```bash
git clone https://github.com/Ddupasquier/rehearsal-db.git
cd rehearsal-db
```

Then build it and download the PostgreSQL image:

```bash
npm ci --ignore-scripts
npm run build
docker pull postgres:17-alpine
```

The build prepares a local copy of Rehearsal for the example project. Rehearsal never
downloads the database image during a rehearsal, so you download it here.

## 2. Make a temporary project

From the Rehearsal repository folder, run this whole block:

```bash
rehearsal_repo=$PWD
tutorial_dir=$(mktemp -d)
cp -R tests/fixtures/postgresql-project "$tutorial_dir/app"
cd "$tutorial_dir/app"
npm install --ignore-scripts --no-save --install-links "$rehearsal_repo"
```

This copies an example project into a new temporary folder and installs Rehearsal into
it. Nothing starts or changes a database yet. (`--install-links` installs a real copy
rather than a link back to the repository; the VS Code extension won't use a package
that lives outside the project's folder or its Git repository.)

The example project contains:

- an older migration that creates a `widgets` table, already included in the sample
  data;
- a new migration, `20260101000100_add_widget_description.sql`, that adds a
  `description` column;
- one made-up widget row;
- a reviewed sanitization policy, the decision for every column of sample data;
- a **proof**: a small check that the migrated database looks right.

The example uses the runtime ID `rehearsal-postgresql-fixture` and port `59422`. Run one
copy at a time, or change `runtime.projectId` and `runtime.databasePort` in
`rehearsal.config.mjs` to unused values first. If the port is busy, see
[port troubleshooting](troubleshooting.md#a-port-is-already-in-use-or-cannot-be-bound)
and pick another free port; don't stop other services to make room. This example checks
the database only; it has no web page to open.

## 3. Create the baseline

Open the guide:

```bash
npx --no-install @rehearsal-db/core
```

The example's settings file and sample data already exist, so the guide starts at
**Stage 3 of 4**. Choose **Create the baseline**, accept the detected record and ledger
files, read the summary and confirm.

You should now see **Stage 4 of 4**, with every item checked. The baseline is saved and
won't change.

## 4. Rehearse the new migration

Choose **Run a rehearsal**. The guide lists one candidate, the migration the baseline
doesn't include yet:

```text
20260101000100_add_widget_description.sql
```

Confirm it. Rehearsal starts a local PostgreSQL database that only your computer can
reach, loads the baseline, applies the migration and runs the proof.

You should see a passing result that ends with the example's proof message. Afterward,
Rehearsal stops the database and keeps its data. To check that database yourself later,
run `npx --no-install @rehearsal-db/core start`, then
`npx --no-install @rehearsal-db/core verify`.

## 5. Break a migration on existing data

Now the useful part: a migration that works on an empty table and fails on real rows.
The example widget has no `description`, so making that column required will fail.

Exit the guide. From the temporary `app` folder, copy the deliberately unsafe migration
in as a new one:

```bash
cp demo/require-description.sql database/migrations/20260101000200_require_widget_description.sql
npx --no-install @rehearsal-db/core
```

Choose **Run a rehearsal** again. This time there are two candidates, including the new
`20260101000200_require_widget_description.sql`. Confirm them. You should see a
failure, not a pass:

```text
Migration SQLSTATE: 23502.
Rows do not satisfy a NOT NULL requirement.
```

The first line of the failure names `20260101000200_require_widget_description.sql`,
the line where PostgreSQL stopped and the file's place among the two candidates. The
explanation suggests looking for empty values and filling them in first. Rehearsal
keeps the SQL and row values out of the message.

Notice what kind of failure this is. The SQL is valid; PostgreSQL refused it because the
existing data breaks the new rule. On an empty table it would have passed.

Rehearsal never marks a failed sandbox as good. It may remove the throwaway database
while cleaning up; if it warns about cleanup, some resources may remain. Don't assume
from the message alone that the failed change was rolled back or that earlier edits in
the sandbox survived. The baseline is untouched either way.

## 6. Fix it and rehearse again

Exit the guide. Replace the new migration with a version that fills in missing
descriptions before making the column required:

```bash
cp demo/backfill-and-require-description.sql database/migrations/20260101000200_require_widget_description.sql
npx --no-install @rehearsal-db/core
```

Choose **Run a rehearsal**. Because the file changed, its **digest**, the fingerprint
you approve, is new too, so Rehearsal asks you to confirm again. Confirm it. Rehearsal
starts over from the same baseline and applies the fixed migration. The proof should
now pass.

You could edit this migration freely because it had never been deployed. Once a
migration has run on a real database, don't change it: write a new migration instead.

## 7. Open the project in VS Code (optional)

To try the same project in the editor, exit the guide, open the temporary `app` folder
in VS Code and install the [Rehearsal DB extension](vscode.md). On Windows, open the
folder through **Remote - WSL**. Trust the project after reviewing its files, then
choose **Rehearsal: Open Dashboard** from the Command Palette, and refresh it if it was
already open. Opening or refreshing the dashboard only reads; it doesn't rerun anything
or reset the database.

If the dashboard says the package is linked from outside the project, repeat the
install command from step 2 in the `app` folder and refresh. Don't bypass that check or
reset anything to make it go away.

## 8. Check and clean up

Exit the guide, then run these one at a time:

```bash
npx --no-install @rehearsal-db/core status
npx --no-install @rehearsal-db/core start
npx --no-install @rehearsal-db/core verify
npx --no-install @rehearsal-db/core reset
npx --no-install @rehearsal-db/core stop
npx --no-install @rehearsal-db/core discard
```

They show the sandbox's status, start it, check it, put it back to the baseline, stop
it and finally delete it. `discard` removes only this example's container and data.
The temporary folder stays on disk; delete it when you're done.

## What you learned

You watched a valid migration fail on existing data, read a safe explanation of why,
fixed the migration before it was ever deployed, approved the changed file and proved
the fix against the same starting data. Rehearsal checked the result and cleaned up only
what it created.

Next, follow [Getting started](getting-started.md) in your own project. Start with
made-up sample data until your proof is reliable.

Contributors can run the automated PostgreSQL and Supabase example checks described in
[Contributing](https://github.com/Ddupasquier/rehearsal-db/blob/main/CONTRIBUTING.md).
Those are separate from this tutorial.
