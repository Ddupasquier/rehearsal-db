# Rehearsal video — accuracy and music revision

The revised 60-second landscape and portrait overviews retain the observed outcomes and add explicit boundaries around them. Both include the original lo-fi instrumental **Quiet Rehearsal**. Dylan approved this revision for publication. The videos linked from the demo README contain these corrections and the original music.

## What was checked and corrected

| Scene       | Verified presentation and boundary                                                                                                                                                                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 00:00–00:05 | PostgreSQL, Supabase and scoped SQLite are covered. The overview is an edited presentation of synthetic execution evidence.                                                                                                                                                                                             |
| 00:05–00:13 | PostgreSQL uses the same candidate file and candidate-set digest for both real Rehearsal controls. The empty **widgets table** passes; one NULL-bearing widget causes failure. This does not describe an entirely empty database.                                                                                       |
| 00:13–00:20 | The reviewed backfill changes the approval digest. Actual fixture HTTP/database checks retain the widget and verify the NOT NULL constraint's metadata. A negative NULL insert is not claimed for PostgreSQL.                                                                                                           |
| 00:20–00:29 | Supabase's SQL, local Auth identity and Storage checks are real. The readiness server returns static HTTP 200. The configured application proof is synthetic, and external provider browser sign-in is not demonstrated. The synthetic-proof limitation appears in large text and captions.                             |
| 00:29–00:39 | The empty SQLite comparison is labelled **Direct SQLite control**: it executes the identical user schema and candidate directly in memory. The populated comparison runs through Rehearsal with three synthetic accounts and a sanitized baseline.                                                                      |
| 00:39–00:48 | A reviewed DEFAULT plus an explicit reset passes the SQLite app/database proof. The proof checks all three accounts, replacements and active statuses, and rejects a new NULL value. Recorded source/baseline hashes remain equal. The separate known table rename/rebuild issue is disclosed, with its fix unreleased. |
| 00:48–00:55 | SQL, native PostgreSQL Prisma/Drizzle and VS Code Starter are labelled **documented capabilities**. The execution examples in this overview use SQL migrations. Current published labels are Core **2.3.1** and Starter **0.1.30**. Broader targets and hosted runs are labelled planned.                               |
| 00:55–01:00 | The official project documentation and feedback issue are linked. No adoption or tester-participation claim is made.                                                                                                                                                                                                    |

The recorded SQLite example remains labelled **Core 2.3.0 / Node 24.21.0 / SQLite 3.53.4 / Linux x64**. The video separately states the documented SQLite qualification: **macOS arm64 / Node 24.21.0 / SQLite 3.53.4**. Observing a successful Linux run does not expand that qualification.

## Independent evidence review

The review retrieved the original PostgreSQL and Supabase CI job logs and the fixture source at the recorded commit. Every retained PostgreSQL result object and the retained Supabase result object exactly matched JSON parsed from those original logs. Both jobs succeeded and recorded the source commit and source-packed Core 2.3.1 artifact. All 11 SQLite command records also matched their individual stdout/stderr files.

The current README, capability catalog, roadmap, SQLite guide, official release records, registry version and the open issue/fix status were checked separately. This separates present availability from historical execution versions. A second review checked the revised renderer and both complete contact sheets for remaining scope, attribution or layout problems.

This was an audit of retained synthetic executions and current documentation. It did not rerun the latest release. The SQLite archive does not contain the original database binaries, so hash equality is supported by recorded calculations and assertions, not a fresh rehash of those absent files. CI logs retain assertion-backed summaries rather than every child command's complete output.

## Primary sources

- [Current README at the verified main commit](https://github.com/Ddupasquier/rehearsal-db/blob/f53c1b90f481a131f53db068f5dba2bc22590ad2/README.md)
- [Capability catalog at the same commit](https://github.com/Ddupasquier/rehearsal-db/blob/f53c1b90f481a131f53db068f5dba2bc22590ad2/docs/capabilities.md)
- [Roadmap at the same commit](https://github.com/Ddupasquier/rehearsal-db/blob/f53c1b90f481a131f53db068f5dba2bc22590ad2/docs/roadmap.md)
- [Original CI execution, run 46178361851](https://github.com/Ddupasquier/rehearsal-db/actions/runs/46178361851)
- [Recorded PostgreSQL fixture](https://github.com/Ddupasquier/rehearsal-db/blob/27d17d58e8bc823cc4d33c762b2c10e9fc785a47/scripts/verification/fixtures/postgresql.mjs)
- [Recorded Supabase fixture](https://github.com/Ddupasquier/rehearsal-db/blob/27d17d58e8bc823cc4d33c762b2c10e9fc785a47/scripts/verification/fixtures/supabase.mjs)
- [Core 2.3.1 release](https://github.com/Ddupasquier/rehearsal-db/releases/tag/v2.3.1)
- [Starter 0.1.30 release](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v0.1.30)
- [SQLite rename/rebuild issue 257](https://github.com/Ddupasquier/rehearsal-db/issues/257) and [unmerged draft fix 259](https://github.com/Ddupasquier/rehearsal-db/pull/259)
- [Project documentation](https://ddupasquier.github.io/rehearsal-db/) and [feedback issue 256](https://github.com/Ddupasquier/rehearsal-db/issues/256)

The primary sources above identify the exact documentation and execution snapshots. Retained execution summaries are linked from the demo README. The original SQLite source/output archive remains unchanged at [rehearsal-sqlite-demo-source.zip](../rehearsal-sqlite-demo-source.zip). The private review package also retains the detailed source snapshots and audit working files.

## Original lo-fi soundtrack

**Quiet Rehearsal** is a 60-second, 80 BPM instrumental: warm electric piano, bass, sparse mallet melody, restrained swung drums and quiet procedural tape texture. The composition and every instrument were synthesized from the included source; no third-party recordings, samples, soundfonts or vocals were used.

The 48 kHz stereo PCM24 master measures **−23.00 LUFS**, **−9.57 dBTP**, and **1.80 LU** loudness range. The track includes a gentle entrance and fade-out and is mixed directly into both overview exports as 192 kbps AAC. The video remains usable with its sound muted.

The music master used for the videos has SHA-256 `8e6f70ec8356918c9d8820aa74b4a1405f92b06e7bc05daafdac49be82946c63`. The WAV is regenerated by the [composition and mastering source](../reproduction/README.md). The included mastering report retains the original working filename for that same master.

## Export verification and review status

Both final files are 60 seconds at 24 fps, H.264 video with stereo 48 kHz AAC audio: landscape **1920×1080**, portrait **1080×1350**. Full audio/video decode, stream inspection and post-AAC loudness/peak measurements are recorded in `media-verification.json`. The reproduction script regenerates the complete contact sheets alongside its video outputs.

The separate SQLite terminal replay is unchanged and remains silent. The landscape and portrait overview files on this page are the approved revision with original lo-fi music.
