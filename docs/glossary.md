# Glossary

Rehearsal uses a handful of words in specific ways. Here they are in plain language,
starting with the ones you'll see first.

## The words you'll see first

**Migration** — a small file that changes your database's structure, such as adding a
column, renaming a table or making a field required. Tools like Prisma, Drizzle and
Knex write migrations for you; you can also write them as plain SQL.

**Rehearsal** — one practice run of your new migrations. Rehearsal loads your baseline
into a throwaway database, applies the migrations you approved, checks the database and
runs your proof. If any step fails, the rehearsal fails.

**Baseline** — the saved starting point every rehearsal begins from: safe sample rows,
plus a record of which migrations those rows already include. Once created, a baseline
never changes, so every rehearsal starts from exactly the same data. Start with
made-up rows; see [Baselines](baselines.md).

**Sandbox** — the throwaway local database a rehearsal runs in: a PostgreSQL or Supabase
database in Docker, or a SQLite file. You can open your app against it and try things
by hand. The docs also call it the **runtime**.

**Proof** (or **application proof**) — your project's test command, such as `npm test`,
which Rehearsal runs against the sandbox after the migrations. A rehearsal passes only
if the proof passes, and it proves only what your tests check.

**Candidate migrations** — the migrations your baseline doesn't include yet. These are
the ones a rehearsal applies, in order, and the ones you approve before it runs.

**READY** — what `npx @rehearsal-db/core doctor` reports when your project has
everything it needs. Otherwise it reports `NOT READY` and names what to fix.

**The guide** — the interactive menu you get from `npx @rehearsal-db/core` in your
project. It shows which of four stages you're at and offers the next step.

## Sample data and privacy

**Records** — the sample rows in a baseline, stored as NDJSON: one JSON object per
line, each naming its table and its row.

**Migration ledger** — the list of migrations your sample rows already reflect, with a
fingerprint of each file. Rehearsal uses it to tell old migrations from new ones.
A migration in the ledger is **represented** by the baseline.

**Sanitization policy** — your decision for every table and column in the sample data,
such as keep the value, replace it with a safe fake one or leave it out. Rehearsal won't
create a baseline while any column is undecided. [Sanitization](sanitization.md) lists
every choice. In the guide, **Prepare the script** drafts this
policy and **Review the script** walks you through it.

**Production-shaped preparation** — making a baseline from a copy of real data. It's
optional, separate from everyday rehearsals and needs your explicit approval. See
[Production-shaped preparation](production-source.md).

## Approvals and results

**Digest** — a fingerprint (checksum) of exact files. The **candidate digest** covers
the candidate migrations' names and contents. When you approve a run, you approve that
digest, so if any file changes, Rehearsal asks you to approve again. A **combined
digest** covers every database in a project that has more than one.

**Stage** — one step. The guide counts four setup stages. A rehearsal also runs in
stages, such as restoring the baseline, applying migrations and running the proof; its
report lists the ones that passed and the one that failed.

**Verified receipt** — the local record Rehearsal keeps when a sandbox and its exact
migrations passed verification.

## Your project and your computer

**Target** — one database Rehearsal manages for your project. Most projects have one. A
**dependent target** is another local database rehearsed alongside the main one.

**Script** — a `package.json` script, such as `dev` or `test`. Your start and proof
commands usually run one, and `doctor` checks that the scripts they name exist. (The
guide's **Prepare the script** and **Review the script** are about the sanitization
policy instead.)

**Project-owned** — decisions and code that stay in your project rather than in
Rehearsal: which data may be used, how it's cleaned and which tests count as proof.

**Workload** — a Rehearsal command that starts or uses local databases and containers.
With `resources.workloadQueue` turned on, workloads on one computer take turns;
`npx @rehearsal-db/core workloads` lists them.

**Starter** — the free edition of the Rehearsal DB extension for VS Code. Its included
features stay free.

## How the pieces fit

1. Safe sample rows become a locked **baseline**.
2. Your new migration files become a reviewed list of **candidates**.
3. Rehearsal loads the baseline into a throwaway **sandbox** and applies the candidates.
4. Your **proof** runs against that sandbox.
5. A passing proof gives you a verified result.

Rehearsal owns the steps from a finished baseline and your migration folder to a
verified sandbox. Your project decides which data is allowed, how it's cleaned and what
behavior counts as correct.
