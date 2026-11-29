# Rehearsal: try a migration against existing data

I'm Dylan, a full-stack developer in Portland. I'm building Rehearsal because a migration passing on an empty database doesn't tell me whether the application will work with the rows and history it already has.

Rehearsal restores a reviewed, sanitized baseline into a disposable local sandbox, applies the exact migrations you approve, and runs your project's checks. The free CLI covers PostgreSQL, Supabase, and a scoped SQLite file workflow. There's also a free VS Code Starter preview, plus version-pinned Prisma and Drizzle integrations for PostgreSQL.

## Watch the demo

[![Watch the 60-second Rehearsal overview](Rehearsal_Demo_Cover.png)](Rehearsal_Demo_Landscape.mp4)

- [60-second overview: PostgreSQL, Supabase, and SQLite](Rehearsal_Demo_Landscape.mp4)
- [Portrait version](Rehearsal_Demo_Portrait.mp4)
- [57-second SQLite terminal replay](Rehearsal_SQLite_Terminal_Replay.mp4)
- [Overview captions](Rehearsal_Demo_Captions.srt)
- [Reproduce the SQLite example: source, commands, and recorded output](rehearsal-sqlite-demo-source.zip)

The overview presents edited highlights from actual executions. The terminal replay presents retained CLI output with pauses edited for reading. The overview includes Quiet Rehearsal, an original lo-fi instrumental, and remains readable with sound muted. The terminal replay is silent. Both retain their evidence and environment labels.

- [Accuracy review and source boundaries](review/accuracy-review.md)
- [Playback and audio measurements](review/media-verification.json)
- [Reproduce the overview and original music](reproduction/README.md)

## Choose a workflow

| What you use                  | Start here                                                                                                  | Current boundary                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| PostgreSQL and SQL migrations | [Disposable tutorial](https://ddupasquier.github.io/rehearsal-db/tutorial/)                                 | Local Docker runtime; use the supported environment and toolchain versions.                          |
| Supabase                      | [Project setup](https://ddupasquier.github.io/rehearsal-db/getting-started/)                                | Local Supabase stack, with separately reviewed Storage and authentication configuration.             |
| SQLite                        | [SQLite guide](https://ddupasquier.github.io/rehearsal-db/sqlite/)                                          | Scoped native file workflow; initially qualified on macOS arm64, Node 24.21.0, and SQLite 3.53.4.    |
| Prisma Migrate                | [Native Prisma setup](https://ddupasquier.github.io/rehearsal-db/configuration/#native-prisma-migrations)   | Version-pinned PostgreSQL integration; other Prisma database providers are outside this integration. |
| Drizzle                       | [Native Drizzle setup](https://ddupasquier.github.io/rehearsal-db/configuration/#native-drizzle-migrations) | Version-pinned PostgreSQL integration; other Drizzle providers are outside this integration.         |
| VS Code                       | [Install Starter](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db)            | Free editor preview using the project's Core package and its database limits.                        |

The [capability catalog](https://ddupasquier.github.io/rehearsal-db/capabilities/) owns the exact supported versions and platforms. Native Windows runtime is not supported; WSL 2 is a compatibility preview. Broader database integrations and hosted runs remain planned; see the [roadmap](https://ddupasquier.github.io/rehearsal-db/roadmap/).

As of November 28, 2026, the verified public releases are [Core 2.3.1](https://github.com/Ddupasquier/rehearsal-db/releases/tag/v2.3.1) on [npm](https://www.npmjs.com/package/@rehearsal-db/core) and [Starter 0.1.30](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v0.1.30) on Marketplace. These documentation and setup refreshes do not change the recorded runtime behavior.

For your own project, follow the setup guide before running a rehearsal:

```bash
npm install --save-dev @rehearsal-db/core
npx rehearsal
```

## What the recordings establish

| Execution  | Observed result                                                                                                                                                                                                                                         | Evidence                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL | The same required-column change passed with an empty widgets table and failed with one existing NULL-bearing widget. Both controls run through Rehearsal. A reviewed backfill passed the real HTTP-to-database application proof and preserved the row. | [Execution details](evidence/ci-postgresql-evidence.json), [completed CI run](https://github.com/Ddupasquier/rehearsal-db/actions/runs/46178361851) |
| Supabase   | SQL, local Auth identity, Storage and failure-recovery checks ran. The static local server returned HTTP 200. Its configured proof command was synthetic; application business logic and external OAuth browser sign-in were not demonstrated.          | [Execution details](evidence/ci-supabase-evidence.json), [completed CI run](https://github.com/Ddupasquier/rehearsal-db/actions/runs/46178361851)   |
| SQLite     | A new required column failed against three synthetic accounts. The reviewed default plus explicit reset passed real HTTP/application assertions; recorded before/after source and sanitized-baseline hashes match.                                      | [Execution summary](evidence/sqlite-summary.json), [reproducible source and output](rehearsal-sqlite-demo-source.zip)                               |

The PostgreSQL and Supabase recordings use source-packed Core 2.3.1 from commit `27d17d58e8bc823cc4d33c762b2c10e9fc785a47`. The SQLite recording uses unmodified published Core 2.3.0 with Node 24.21.0 and SQLite 3.53.4 on Linux x64. That observed Linux run does not expand the published SQLite platform qualification. Prisma, Drizzle, and VS Code are identified as documented capabilities; this package does not contain fresh execution recordings of those interfaces.

The empty SQLite comparison executes the same user-table schema and candidate directly in memory. Only the populated SQLite comparison runs through Rehearsal. The retained archive omits the original SQLite database binaries, so unchanged hashes are supported by recorded calculations and assertions, not a fresh rehash of those absent files.

The evidence files preserve the paths and version observations captured during those runs. The release snapshot above describes current public availability.

**Known SQLite issue:** some ordinary table-rename/rebuild migrations are refused. [Issue #257](https://github.com/Ddupasquier/rehearsal-db/issues/257) and [PR #259](https://github.com/Ddupasquier/rehearsal-db/pull/259) track the fix. The fix is not merged or released as of this demo publication.

## Try it and tell me where it gets awkward

I'd like to connect with other developers and get practical feedback across these workflows. Getting stuck is useful feedback too.

1. Check that your platform and tool versions fit the supported scope.
2. Try the disposable tutorial or a synthetic example for your workflow.
3. Tell me how far you got, what was confusing, whether the result was useful, and which migration problem you'd want to test next.

**[Leave first-use feedback here](https://github.com/Ddupasquier/rehearsal-db/issues/256).** Include your database, migration tool, OS/architecture, Node version, and Core/Starter versions. Share synthetic or reviewed, redacted output; leave out connection strings, private migrations, credentials, and database rows.

[Project source](https://github.com/Ddupasquier/rehearsal-db) · [Documentation](https://ddupasquier.github.io/rehearsal-db/) · [Current capabilities](https://ddupasquier.github.io/rehearsal-db/capabilities/)
