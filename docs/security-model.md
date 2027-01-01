# Security model

Rehearsal assumes a mistake is more likely than an attacker. Its design makes ordinary
misconfiguration fail closed before a state-changing operation.

## Trust boundaries

The engine trusts reviewed package code, strict declarations, a verified active baseline,
and exact migration bytes. It does not trust ambient environment variables, hosted
project state, unknown fields, changed history, incomplete artifacts, or an unverified
runtime.

Core rejects hosted rehearsal targets and filters inherited credentials. Your app
and tests can still read files or contact services independently. Check their
[local settings](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env)
before running them. With the optional [GitHub Action](ci.md), the local database
runs on the GitHub-hosted runner.

## Independent barriers

- loopback-only application and service URLs;
- a dedicated unlinked Supabase workdir, or an exactly named and labeled PostgreSQL
  container and volume;
- exact non-overlapping local ports;
- a clean child-process environment that omits hosted credentials;
- immutable baseline files and checksums;
- exact migration-prefix and candidate digests;
- local runtime labels used for bounded stop/removal;
- PostgreSQL images must already exist locally and are never pulled implicitly;
- plain PostgreSQL receives a fresh random password per disposable runtime, retained
  only in owner-readable ignored runtime files;
- successful receipts written only after verification.
- separate exact-digest approval for source setup, source retirement, and identity claim;
- short-lived source readers limited to reviewed views/columns and deny checks;
- externally provisioned readers require canonical view-definition receipts,
  `security_barrier`, independent ownership, an exact non-system readable-column surface,
  no write or role-escalation paths, and database-enforced expiration;
- bounded read-only extraction with no raw dump or row-value logging;
- exhaustive privacy policy version 2 with an owner-only local pseudonym key;
- application children receive only explicit local mappings and stay in an owned process
  group.
- only one state-changing Rehearsal command may own a project at a time; stale locks are
  recovered after their process exits;
- a state-changing command fingerprints its installed Rehearsal package and refuses to
  continue if that installation changes while the command is running.

Explicit VM shutdown is a separate, configuration-independent action. It takes the
shared lifecycle lease and rejects known project operations rather than creating
its own project lock. Its exact review covers the shared VM and affected workloads;
it does not claim ownership of another project's data. The
[VM shutdown policy](runtime-lifecycle.md#shut-down-the-vm-explicitly) owns supported
backends, positive process-exit proof, cancellation uncertainty and data-preserving
limits. Automatic owned-idle shutdown retains its narrower receipt requirements.

No single environment variable or config edit can redirect runtime commands to
production. Optional source preparation is a separate boundary and never provides a
hosted execution mode.

External source mode verifies access but does not own it. Rehearsal makes no source-side
changes and removes only its local credential and receipt. The provider owns early
revocation and the database enforces the reviewed short expiration; Rehearsal never
reports local cleanup as proof that a provider-owned role was deleted.

## Optional update metadata

The interactive guide asks before making its update request. Checks use only npm's fixed public HTTPS endpoints for this package's `latest`
and `beta` metadata, with one shared three-second deadline, a 64 KiB limit per response
and no redirects. Stable installations check only `latest`; preview installations check
both so they can discover promotion to a stable release.
No project names, paths, credentials, database values or telemetry are sent. npm still
receives an ordinary network request, including its originating network address.

Guide reminders require explicit consent. From Core 2.5.0, ordinary human-terminal
commands also make
a best-effort public release check with a 750 ms network deadline, respecting disabled
reminders and skipped releases without writing preferences or installing anything.
JSON, CI, pipes, help/version and shutdown commands do not check. The Core 2.6
capability query is also network-free. The owner-private
`~/.cache/rehearsal/updates-v1.json` stores only bounded preference timestamps and a skipped
public version, never project data. Disable reminders in the guide or set
`REHEARSAL_UPDATE_CHECK=off`; network/cache failures never block local recovery.
`REHEARSAL_UPDATE_STATE_DIR` may select another absolute owner-private state directory;
symlink files/directories, unsafe permissions and oversized state are refused. This
selector cannot redirect the network request or authorize an installation.
Preference saves use a private exclusive-create `updates-v1.lock` and compare the previously
read state while holding it, so a stale guide cannot overwrite a successfully saved Disable
choice. Contention fails immediately; locks are never stolen or removed based on age.
Automatic guide checks stop if that save fails; an explicitly approved one-time check may continue
without saving preferences. If an abnormal exit leaves a lock, close other guide sessions
and inspect the selected state directory before manually removing only `updates-v1.lock`.
This is an advisory preference lock, not a runtime or cross-project operation lock.

Release availability is not compatibility or successful installation. Stable installations
never receive preview suggestions. Preview installations can discover a newer stable
release, explicitly labelled as stable; nothing changes channel automatically.
Equal/newer or custom/unverified installations are not replaced.
The guide prints an exact update command before its choice and exits if the user selects installation instructions, preserving
the installed-package fingerprint guard. Dependency changes still require the user's
separate action and review. Checks never start infrastructure or change a release channel.

## Optional requests to Claude

`result explain`, `doctor explain`, `candidates review` and `candidates proofs` are the
only commands that can send project content to a third party, and only on request. This
paragraph describes `result explain`; the other three are covered below. Its preview
prints the exact request and sends nothing. Sending needs `ANTHROPIC_API_KEY` and
`--confirm-explain=` with the digest of that exact text, so a changed file or model
cannot be sent under an earlier review. The request goes
only to `https://api.anthropic.com`, without redirects, and holds the saved failure
summary, the failed migration file's SQL and the database's first error line when one
was kept, after masking connection strings, JWTs, bearer tokens and Supabase keys. It
never holds baseline data, credentials or the rest of the database tool's output. The
error line is the one part that can quote a value from your data, and the preview
shows it before anything is sent. Rehearsal keeps that line in an owner-only file
beside the saved result after a failed Supabase or PostgreSQL migration; it leaves the
machine only through a confirmed request. Rehearsal reads the key from the environment, never stores or
prints it, and applies nothing from the answer. Anthropic handles the request under
the terms of your own API account. See
[Explaining a failed migration](commands.md#explaining-a-failed-migration).

`candidates review` follows the same rules with `--confirm-review=`. Its request holds
the pending migrations' filenames and SQL after the same masking, and nothing else.
Its answer is advice: it never blocks, changes or approves a run. See
[Production-risk review with Claude](commands.md#production-risk-review-with-claude).

`candidates proofs` follows the same rules with `--confirm-proofs=`. Its request holds
the pending migrations' filenames and SQL after the same masking, and the database
engine of each target, and nothing else. Its answer is a draft: Rehearsal adds no proof
to the configuration and runs nothing from it. See
[Draft proof checks with Claude](commands.md#draft-proof-checks-with-claude).

`doctor explain` follows the same rules with `--confirm-explain=`. Its request holds
Rehearsal's own findings from `doctor`, the detected database, migration tool, package
manager and tool versions, with environments renamed and recognised paths and secrets
masked. It holds no project file, configuration or data. `result explain` sends the
same kind of summary, without SQL, when the latest result stopped without naming a
migration file. See
[Explaining doctor findings](commands.md#explaining-doctor-findings).

## Identity providers

An optional external identity handshake is distinct from database access. Only declared
credential names are read from an ignored owner-only file, and the callback must target
local Auth. The local account may represent a sanitized production identity, but its
session and writes remain local.

Account association is one local transaction. Rehearsal removes a signup-created row
only when its complete declared default shape still matches, refuses unrelated local
application data, verifies required role references and an optional token hook, and can
copy, byte-check, and retire only declared placeholder-owned Storage paths. Immutable
audit references may explicitly retain their synthetic historical actor. Rehearsal also
refuses to rewrite application paths when copied records refer to files that are absent
from local Storage. Existing browser JWTs still require an ordinary refresh or new
sign-in.

Declared test accounts are made-up users in local Auth only. Their addresses use the
reserved `.test` domain, they hold no copied data, and their passwords are derived from
a key that stays in the ignored `.rehearsal/secrets/` directory, readable only by its
owner. The passwords appear in the ignored runtime environment file and, on request, in
the terminal; they are not in tracked files or `--json` output. A test account signs in
through ordinary local Auth, so RLS, role checks and token hooks apply to it as they do
to any user. See [Test accounts](runtime-policies.md#test-accounts).

`identity sign-in` lets a developer sign in as a copied account's placeholder user. That
is impersonation, so it is opt-in per account, shows a preview and needs a confirmation
that names the account. It writes only to the loopback sandbox database, only to rows
that are still the placeholders restore created, and never to the source. The password
is derived from the same owner-only key, is printed in the terminal only, and the
remembered choice stays in the ignored `.rehearsal/secrets/` directory. The data behind
the account is the sanitized baseline; nothing real about the person is exposed beyond
what the baseline already holds. See
[Sign in as a copied account](commands.md#sign-in-as-a-copied-account).

## Remaining responsibilities

Rehearsal cannot prove that retained data is lawful, a sanitization rule is ethically
appropriate, a migration has the intended business meaning, or a real provider flow was
observed. Repository owners must review those decisions and protect artifacts. The
configuration barriers are not an operating-system firewall.

Report vulnerabilities through the
[private security form](https://github.com/Ddupasquier/rehearsal-db/security/advisories/new)
in this repository. A GitHub account is required. Never put
credentials, source data or exploit details in an ordinary issue.
