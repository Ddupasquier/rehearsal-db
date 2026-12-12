# Glossary

**Application proof** — your project's proof command, such as `npm test`, run against the
rehearsed database after the migrations. A rehearsal passes only if the proof passes, and it
proves only what the proof checks.

**Baseline** — immutable sanitized starting artifact.

**Candidate digest** — checksum binding the exact candidate filenames and bytes.

**Candidate migration** — ordered migration suffix not represented by the baseline.

**Combined digest** — one checksum binding candidate or cleanup sets across every target.

**Dependent target** — another isolated local database managed with the primary runtime.

**Doctor** — `rehearsal doctor`, which checks dependencies, inputs and safety rules and
reports either READY or what to fix.

**Project-owned** — application-specific policy or code that remains outside the package.

**Represented migration** — historical migration whose exact bytes are bound into the
baseline.

**Runtime** — writable local sandbox: an owned PostgreSQL/Supabase environment or
SQLite file. Stop preserves its data; reviewed reset or discard can replace or remove it.

**Sanitization policy** — exhaustive project decision for every exported field.

**Script** — a `package.json` script, such as `dev` or `test`. Start and proof commands
usually run one, and `doctor` checks that the scripts they name exist.

**Stage** — one step of a rehearsal run, such as restoring the baseline, applying the
migrations or running the application proof. A run report lists the stages that passed
and the one that failed. The guide also counts its setup steps as stages.

**Starter** — the free tier of the Rehearsal DB extension for VS Code. Included Starter
features stay free.

**Verified receipt** — local evidence that the exact runtime and candidate suffix passed.

**Workload** — a Rehearsal command that starts or uses local database engines and
containers. With `resources.workloadQueue` enabled, the workloads on one machine take
turns; `rehearsal workloads` lists them.

## How the pieces fit

1. Safe rows become a locked baseline.
2. Migration files become a reviewed plan.
3. Both go into a disposable local database.
4. The application proof runs against that database.
5. A passing proof gives a verified result.

The reusable package owns the path from a completed baseline plus migration directory to
a verified local runtime. The consuming project owns everything that decides which source
data is allowed, how it is transformed, and what application behavior counts as correct.
