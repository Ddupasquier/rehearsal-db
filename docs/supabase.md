# Test Supabase migrations before you deploy

`supabase db reset` rebuilds your local database from your migrations and seed file. A
migration that depends on the rows already in production can pass there every time and
still fail when you deploy it.

Take a migration that makes profile emails unique:

```sql
alter table public.profiles
  add constraint profiles_email_key unique (email);
```

After `supabase db reset` the table holds only your seed rows, so the constraint is
created and the reset succeeds. Production has two profiles with the same email, and
PostgreSQL refuses the same statement:

```text
ERROR:  23505: could not create unique index "profiles_email_key"
DETAIL:  Key (email)=(ana@example.com) is duplicated.
```

The SQL is valid. The data is the problem, and a rebuilt database doesn't have that
data. Rehearsal applies the migration to rows shaped like yours first, so you see this
error on your computer and not during a deploy.

This walkthrough is for projects built on Supabase, with migrations in
`supabase/migrations`. Rehearsal starts its own private Supabase stack on your computer,
under its own name and ports, loads safe sample data, applies your new migrations and
runs your tests. Sign-in (Auth), file storage (Storage) and the Data API run in that
private stack too. Check that your app and tests use its local settings, especially
if they [load their own environment files](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).

## What you need

- **Node.js 22, 24 or 26.** Node.js 24 is recommended.
- **Docker**, or another Docker-compatible app, running on your computer. `docker info`
  should finish without an error.
- **The Supabase CLI**, at the version listed in
  [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md),
  installed in your project or on your `PATH`. It downloads its own images the first
  time it starts.
- **Your migrations in `supabase/migrations`**, named `YYYYMMDDHHMMSS_name.sql`, the way
  the Supabase CLI names them.

## 1. Install Rehearsal

In your project folder:

```bash
npm install --save-dev @rehearsal-db/core
```

## 2. Create your settings file

Open Rehearsal's guide:

```bash
npx @rehearsal-db/core
```

Choose **Set the stage**. It drafts `rehearsal.config.mjs` and a separate
`infrastructure/rehearsal/supabase/config.toml` for Rehearsal's private stack, and shows
them before it writes anything. Your project's own `supabase/config.toml` isn't changed.
Then open `rehearsal.config.mjs` and check:

- `supabase.migrationDirectory` is `"supabase/migrations"`.
- Every line marked `CHECK`, especially the commands it found in `package.json`, such as
  the one that runs your tests.

The private stack runs the database, Auth, Storage, the Data API, the gateway and local
mail. If your tests need Studio, Realtime, Edge Functions, analytics or image transforms,
set `supabase.serviceProfile` to `"full"` and turn those services on in the Rehearsal
`config.toml`; see [Container runtime](configuration.md#container-runtime-and-cleanup).

Prefer commands? `npx @rehearsal-db/core setup --target=supabase` previews the same
files, and adding `--write` creates them.

## 3. Draft your sample data

A **baseline** is the starting point every rehearsal begins from: safe sample rows, plus
a record of which migrations they already include.

If Rehearsal's private stack is running, stop it first with
`npx @rehearsal-db/core stop`. Then, in the guide, choose **Draft a first baseline**. It
asks which migration the baseline already includes. Answer with the 14-digit version of
the newest migration your hosted project already has. Every later migration becomes one
you'll rehearse.

The draft starts a throwaway Supabase stack, and the Supabase CLI applies your
migrations up to that point. It adds three made-up rows to each table in your own
schemas, but not to `auth`, `storage` or other Supabase-managed schemas. Columns that
point at `auth.users(id)` get made-up Auth users, which are created when the baseline is
loaded. Then it removes everything it started. Review the sample rows and the privacy
policy it shows, then choose **Create the baseline**.

The same steps as commands:

```bash
npx @rehearsal-db/core baseline draft --through=20260101000000
npx @rehearsal-db/core baseline draft --through=20260101000000 --write
```

Then run the `baseline create` command it prints.

## 4. Check your setup

```bash
npx @rehearsal-db/core doctor
```

It prints `READY`, or `NOT READY` with the problem to fix. If it reports a Supabase CLI
problem, see [Troubleshooting](troubleshooting.md#doctor-reports-a-supabase-cli-problem).

## 5. Run a rehearsal

Add or pull in a new migration, then choose **Run a rehearsal** in the guide. Read the
list of migrations it will apply and confirm. Rehearsal resets its private stack to your
baseline, applies those migrations, checks the database and runs your tests. It ends with
one line. When a migration fails, that line names the file. Fix the migration and run
again; if it's already deployed, write a new migration instead.

## Optional: sign-in and stored files

- **Sign-in with Google or GitHub.** Rehearsal can set up a local OAuth connection in its
  private stack. Your client ID and secret stay in an ignored file that only you can
  read, never in the settings file. See
  [Supabase authentication](configuration.md#supabase-authentication).
- **Files in Storage.** A baseline can include a small, approved set of local files for
  Storage. Each is checked against a checksum and must stay inside your project. See
  [the Storage manifest](baselines.md#storage-manifest-optional).

## Good to know

- Auth and Storage only exist in the Supabase setup. Plain PostgreSQL has neither.
- Prisma, Drizzle and Knex aren't supported with Supabase in Rehearsal; they work with
  [plain PostgreSQL](postgresql.md).
- Core rejects hosted Supabase projects as rehearsal targets.
  [Preparing data from a real source](production-source.md) requires separate approval.

## Official documentation

- [Supabase local development](https://supabase.com/docs/guides/local-development)
- [Supabase CLI: getting started](https://supabase.com/docs/guides/local-development/cli/getting-started)
- [Database migrations in Supabase](https://supabase.com/docs/guides/deployment/database-migrations)

## Rehearsal reference

- [Configuration reference](configuration.md)
- [Baselines](baselines.md)
- [Container runtime lifecycle](runtime-lifecycle.md)

## Where to next?

- **[Use the VS Code dashboard](vscode.md)** — See waiting migrations and run them with one button.
- **[Keep personal data out](sanitization.md)** — Decide what happens to each column before you use real data.
- **[Test your app, not just the database](standalone-workflow.md)** — Run your tests and open your app on the rehearsed stack.
- **[Manage Docker resources](runtime-lifecycle.md)** — Stop, verify, reset and clean up the private stack.
