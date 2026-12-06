# Rehearsal SQLite sample

`npx @rehearsal-db/core try` copies this sample into a new temporary folder and
rehearses its pending migration. Every record is synthetic.

- `migrations/20260101000000_create_library.sql`: the schema the sample database
  already has. `try` records its checksum in `rehearsal/sqlite-ledger.json`.
- `migrations/20260102000000_add_loan_due_dates.sql`: the pending migration.
- `seed.sql`: synthetic members, books and loans. `try` builds `data/library.sqlite`
  from the first migration and this file.
- `rehearsal/sqlite-policy.json`: the privacy decision for every column. Member names
  and emails are replaced in the baseline.
- `proof.mjs`: the application proof. Rehearsal runs it against the rehearsed copy.
- `rehearsal.config.mjs`: the Rehearsal configuration.

After `try --keep`, run `npx @rehearsal-db/core result` here to see the saved result.
The [SQLite guide](https://ddupasquier.github.io/rehearsal-db/sqlite/) explains each
setting for a real project.
