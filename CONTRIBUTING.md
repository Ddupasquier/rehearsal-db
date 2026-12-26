# Contributing

Use Node.js 24 and install the locked dependencies with `npm ci`.
The [repository architecture](docs/architecture.md) explains source and test ownership;
[publishing](docs/releasing.md) owns release requirements.

## Before opening a pull request

1. Keep the engine generic. Application table names, policies, credentials and private
   fixtures belong in the consuming project.
2. Preserve fail-closed behavior and add a regression test for safety changes.
3. For public Markdown-only edits, run `npm run docs:check`. For runtime,
   configuration, dependency, tooling or mixed changes, run focused checks during
   development and `npm run check` before review.
4. Run the relevant `test:fixture:*` scenario when runtime behavior changes. Before a
   release, run `npm run release:verify` so every scenario installs one exact tarball.
5. Update the owning documentation and changelog when behavior changes. Changes to
   configuration, baseline formats, CLI/JSON behavior, verification order or exit codes
   need compatibility review and a migration path when required.

Keep public copy focused on its reader's task. Put detailed contracts in their owning
reference and link to them rather than repeating them. Check claims against current code
and published availability. Keep private machine paths, internal trackers, recovery/test
diaries, customer details and business-planning records out of public docs and artifacts.
Preserve required safety, privacy, compatibility and license information.

## Writing user docs

The README, the documentation home, Getting started, the tutorial, the glossary and the
VS Code pages are often someone's first look at Rehearsal. Write them so a developer who
has never tested a migration can follow along:

- **Start with what the reader gets.** One or two sentences in everyday words, before
  any command, version or option.
- **Explain each term the first time it appears**, in plain words, and link the
  [glossary](docs/glossary.md). Prefer "throwaway copy of your database" to "disposable
  runtime" on first mention; the exact term can follow.
- **One task per page, in numbered steps.** After each step, say what the reader should
  see, such as `READY` or the one-line result.
- **Keep exact detail one link away.** Version pins, compatibility matrices, flags and
  JSON fields belong in [capabilities](docs/capabilities.md),
  [COMPATIBILITY.md](COMPATIBILITY.md), [commands](docs/commands.md) and
  [configuration](docs/configuration.md); first-hour pages link to them.
- **Say plainly what is safe and what is not.** State what Rehearsal touches and what it
  never touches. Never soften a real limitation to make a page shorter.
- **Short sentences, active voice, "you".** No emojis, hype or "simply"/"just".

Ordinary added or modified public Markdown receives documentation checks on Node 24
in CI. Renames, deletions, executable files, site tooling, mixed changes and unknown
comparisons retain full checks. Manual and release verification keep their full coverage.
Documentation checks compare production help text and guides without launching the CLI;
invalid-input process contracts remain in the runtime suite.

## Test isolation and evidence

The unit suite uses two workers. On a slow filesystem,
`npm test -- --maxWorkers=1` runs the same checks serially without relaxing assertions
or timeouts. Keep live database scenarios serial. Temporary fixtures must use the
worker-provided `tmpdir()` or shared test-only directory helper, rather than creating
children directly in the checkout's `test-results` directory.

Installed-consumer checks must use the exact packed artifact and preserve unrelated
configuration, data, baselines and runtime identities. Test-only timing allowances do
not change product deadlines. A client exit or cancellation is not proof of backend
termination, rollback or resource cleanup: verify those outcomes independently.
For a throwaway PostgreSQL in development or a spike, use `npm run dev:postgres`, whose
data lives in memory so it can't leave a Docker volume, rather than an ad-hoc `docker run`;
never pair `docker run --rm` with a separate `docker rm -f`, which keeps the volume.
Keep provider output, SQL and row values out of failure reports. Preserve the original
failure when cleanup also fails, and record unavailable or unclassified evidence honestly.

Use public interfaces for independent Test Lab coverage. A private transport probe may
test a narrower package contract, but cannot establish a public end-to-end deadline,
production performance or acceptance on another provider or platform.

## Reports and private data

Use small synthetic reproductions. Never include production data, credentials,
connection strings or real baselines in an issue, fixture or pull request.
Security findings belong in [private vulnerability reporting](SECURITY.md).
