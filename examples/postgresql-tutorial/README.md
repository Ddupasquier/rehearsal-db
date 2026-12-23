# PostgreSQL tutorial project

A small, fictional project for the
[hands-on Rehearsal tutorial](https://ddupasquier.github.io/rehearsal-db/tutorial/).
It installs the published `@rehearsal-db/core` package from npm, so you don't need to
build Rehearsal.

It contains:

- `database/migrations/`: one migration already in the sample data and one new one
- `rehearsal/sanitized-data.ndjson`: one made-up widget row
- `rehearsal/migration-ledger.json`: the migration the sample data already includes
- `rehearsal/sanitization-policy.json`: the decision for every column, and the
  migration cutoff `20260101000000`
- `proof.mjs`: checks the migrated database
- `demo/`: the unsafe migration and its fix, used in steps 5 and 6

Follow the tutorial for the commands. Run it in a temporary folder; nothing here
connects to your own databases.
