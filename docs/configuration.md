# Configuration reference

Since Core 2.9.0, installing `@rehearsal-db/core` leaves your Rehearsal settings
untouched. From the application folder, run `npx @rehearsal-db/core` and choose
**Set the stage** to preview `rehearsal.config.mjs`, local runtime files and Git
ignore entries. Confirm to create the missing files. Existing settings are preserved.

For a command-line preview, use `npx @rehearsal-db/core setup`. Review every `CHECK`
line, especially the command that runs your tests. Run
`npx @rehearsal-db/core setup --write` to create the files.
Keep secrets out of config. Unknown fields and unsupported versions are errors.

Rehearsal evaluates the config in its own process. Anything the config prints to stdout
while loading, such as dotenv 17's `injecting env` line from `import "dotenv/config"`,
goes to stderr with a one-line warning, so command results stay readable. To silence
dotenv, set `DOTENV_CONFIG_QUIET=true` or pass `{ quiet: true }`.

The `.mjs` file works in CommonJS and ESM projects. `// @ts-check` and the public
[TypeScript declarations](typescript.md) provide editor checking without renaming it to `.ts`.

| Find a setting              | Reference                                                                                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Files and inputs            | [Paths](#paths) · [Source preparation](#optional-source-preparation)                                                                                                                                                                 |
| Runtime and resources       | [Container lifecycle](#container-runtime-and-cleanup) · [Resource policies](#resource-review-policies) · [Dependent databases](#dependent-databases)                                                                                 |
| Database and migration tool | [PostgreSQL](#database-runtime) · [SQLite](#sqlite-in-core-230) · [MySQL](#mysql) · [MariaDB](#mariadb) · [Prisma 7](#native-prisma-migrations) · [Prisma 8 RC](#native-prisma-8-migrations) · [Drizzle](#native-drizzle-migrations) |
| Application                 | [Authentication](#supabase-authentication) · [Proof and sessions](#application-proof-and-hands-on-sessions)                                                                                                                          |
| Safety and integration      | [Safety](#safety-fields) · [Ports and identity](#ports-and-project-identity) · [Library entry points](#advanced-library-entry-points)                                                                                                |

The generated Supabase configuration illustrates the shared sections; PostgreSQL,
SQLite and native migration-tool differences follow below.

```ts
// @ts-check
import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
  // Configuration format. Rehearsal will explain if an upgrade is ever needed.
  schemaVersion: 1,
  // Stable local name used in Rehearsal labels and reports.
  project: { name: "example-app" },

  // Project files Rehearsal reads. Every path stays inside this repository.
  supabase: {
    workdir: ".",
    migrationDirectory: "supabase/migrations",
    rehearsalConfig: "infrastructure/rehearsal/supabase/config.toml",
    runtimeWorkdir: ".rehearsal/runtime",
    serviceProfile: "application",

    // Optional local OAuth connection. Secrets stay in the ignored owner-only file.
    // Register http://127.0.0.1:58321/auth/v1/callback with the provider.
    // authentication: {
    //   enableLocalSignup: true,
    //   environmentFile: ".env.rehearsal-service.local",
    //   providers: [
    //     {
    //       name: "google",
    //       clientIdEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_ID",
    //       clientSecretEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_SECRET",
    //       skipNonceCheck: false,
    //       emailOptional: false,
    //     },
    //   ],
    // },
  },
  baseline: {
    artifactDirectory: ".rehearsal",
    sanitizationPolicy: "infrastructure/rehearsal/sanitization-policy.json",
  },
  // Optional, separately approved production-shaped preparation.
  // preparation: {
  //   sourcePolicy: "infrastructure/rehearsal/source-access-policy.json",
  //   privacyKey: ".rehearsal/secrets/privacy.key",
  //   batchRows: 500,
  //   maximumRows: 1000000,
  //   maximumBytes: 2147483648,
  //   diskHeadroomBytes: 67108864,
  // },
  // runtimePolicy: "infrastructure/rehearsal/runtime-policy.json",
  // Optional copied-account association. The JSON stores reviewed matcher hashes only;
  // raw emails/subjects and provider credentials stay in ignored environment files.
  // After setup, run: npx @rehearsal-db/core identity connect
  // identityPolicy: "infrastructure/rehearsal/identity-policy.json",
  containerRuntime: {
    autoStartColima: false,
    stopOwnedColimaWhenIdle: false,
    diskWarningPercent: 80,
    minimumFreeBytes: 8589934592,
  },
  cleanup: {
    retainBaselineGenerations: 1,
  },
  resources: {
    staleAfterSeconds: null,
    retainedEnvironmentCount: 2,
    maximumBytes: null,
    cleanupSchedule: "manual",
  },
  // Optional. Each dependent database uses another complete Rehearsal config.
  // dependentTargets: [
  //   {
  //     name: "publication-api",
  //     configPath: "rehearsal.publication.config.mjs",
  //     prepareCommand: "npm run rehearsal:prepare-publication",
  //   },
  // ],
  application: {
    requiredServices: ["database"],
    // CHECK: replace these when the detected package scripts are not correct.
    startCommand: "npm run dev:rehearsal",
    proofCommand: "npm run test:rehearsal",
    environmentFile: ".rehearsal/runtime.env",
    // environmentVariables: { DATABASE_URL: "primary:DATABASE_URL" },
    readiness: {
      url: "http://localhost:5175/health",
      expectedStatus: 200,
      timeoutSeconds: 30,
    },
    // Add at least one real positive and one negative before enabling.
    // httpProofs: [],
  },
  runtime: {
    displayName: "My local sandbox",
    protected: false,
    target: "supabase",
    applicationUrl: "http://localhost:5175",
    projectId: "example-app-rehearsal",
    apiPort: 58321,
    databasePort: 58322,
    studioPort: 58323,
  },
  safety: {
    allowedHosts: ["127.0.0.1", "::1", "localhost"],
    blockedEnvironmentVariables: [
      "SUPABASE_ACCESS_TOKEN",
      "SUPABASE_DB_PASSWORD",
      "SUPABASE_PROJECT_ID",
    ],
    hostedAccess: "disabled",
    outboundNetwork: "deny",
  },
});
```

## Paths

All paths resolve inside the consuming project. The artifact directory must be named
`.rehearsal`; this is an intentional deletion guard. `runtimeWorkdir` must be its
`runtime` child. The generated application environment file must remain inside the
artifact directory, such as `.rehearsal/runtime.env`.

Rehearsal never overwrites this config. Do not move it merely to inspect a newer template.
After upgrading, run `npx @rehearsal-db/core init` to print the current release's generated
template beside the path of your existing config. This comparison is read-only; adding a
new optional key remains your decision. `npx @rehearsal-db/core init --write` still refuses to
replace an existing config. Rehearsal lists important optional settings that are
available but not enabled before printing the template, so they are easier to find.

If setup was interrupted after creating only some files, rerun
`npx @rehearsal-db/core setup --write`. It recreates missing generated files while preserving every
existing config and local runtime file. When a config itself is invalid, keep it as a
backup, generate a fresh file, and manually carry over only reviewed settings. See
[Getting started](getting-started.md#if-setup-or-an-upgrade-is-interrupted) for
recovery guidance.

### Workspaces and custom paths

In a workspace, install Core in each application that uses it. Run
`npx @rehearsal-db/core` from that application's folder so you can review its
own settings and ports.

Rehearsal checks supported filenames at the project root first, then in supported
subfolders. If it finds a config such as
`infrastructure/rehearsal/rehearsal.config.mjs`, setup keeps it and skips creating
a second config. Run `npx @rehearsal-db/core init --json` and inspect
`data.destination` to see the active path. For other locations, pass
`--config=<project-relative-path>` when running commands.

### Move an existing config to the project root

Relocation is deliberately manual because the config may contain reviewed settings and
JavaScript imports. Rehearsal will never move it or create a competing root file.

From the directory containing `package.json`:

1. Stop active Rehearsal commands and confirm the current path with
   `npx @rehearsal-db/core init --json`.
2. Make a backup outside every supported discovery path, such as
   `.rehearsal/config-backups/rehearsal.config.mjs`.
3. Move—do not copy—the active file to `./rehearsal.config.mjs`. Use `git mv` when it is
   tracked so review history remains clear.
4. Update relative JavaScript `import` specifiers inside the moved file. Imports resolve
   from the config file's own folder, so a nested `../../something.mjs` import usually
   changes after moving to the root.
5. Leave config values such as `migrationDirectory`, `sanitizationPolicy`,
   `runtimePolicy`, `identityPolicy`, and `dependentTargets[].configPath` unchanged unless
   the referenced project file also moved. Rehearsal resolves those values from the
   project root, not from the config file's folder.
6. Run `npx @rehearsal-db/core init --json`, confirm its `destination` is
   `rehearsal.config.mjs`, then run `npx @rehearsal-db/core doctor` and review the Git diff.

If validation fails, restore the backup to its original path. Do not run setup while the
move is half-finished; setup may correctly conclude that no supported config exists.

`preparation.privacyKey` must stay inside `.rehearsal`; it is ignored and owner-readable
only. Source, runtime, and identity policy files are declarations that may be reviewed in
source control. They must never contain passwords, tokens, production URLs, raw owner
identifiers, SQL, or executable code.

## Optional source preparation

`preparation` enables the separate `source` and `baseline refresh` commands. It does not
change ordinary `run`, `reset`, `migrate`, or `verify` behavior.

- `sourcePolicy` declares the hashed target identity, temporary roles, exact export
  columns, public/approved-owner row scope, migration ledger, and optional Storage scope.
- `privacyKey` stores the local keyed-pseudonym secret.
- `batchRows`, `maximumRows`, and `maximumBytes` bound extraction.
- `diskHeadroomBytes` prevents activation when the copy cannot be built safely.

See [Production source](production-source.md) for complete examples and the exact
approval sequence.

`runtimePolicy` replaces common restore adapters with reviewed schemas, allowlisted
extensions, managed triggers, local-only singleton rows, and structural expectations.
The [runtime policy guide](runtime-policies.md#explicit-data-api-grants) also owns the
least-privilege Data API migration checklist and core 1.1.0's optional read-only
required/forbidden privilege declarations. Earlier releases do not accept that new
declaration. Rehearsal never infers or automatically grants API access.
`identityPolicy` declares a hashed verified-email or provider-subject matcher, copied
placeholder, safe signup defaults, required role/reference transfers, Storage path
rewrites, and token checks. Provider credentials stay in the local Supabase runtime
environment; association values stay in named environment variables and only their
SHA-256 receipts are tracked. See
[Runtime and identity policies](runtime-policies.md).

## Container runtime and cleanup

```ts
containerRuntime: {
  autoStartColima: false,
  stopOwnedColimaWhenIdle: false,
  diskWarningPercent: 80,
  minimumFreeBytes: 8589934592,
},
lifecycle: {
  run: "stop-after-run",
  open: "stop-on-application-exit",
  openIdleTimeoutSeconds: null,
},
cleanup: {
  retainBaselineGenerations: 1,
},
```

Rehearsal uses whichever Docker-compatible engine already answers `docker info`. If none
is running and `autoStartColima` is `true`, Rehearsal may run `colima start`. This is an
explicit opt-in because starting a shared Docker engine can also restart unrelated
containers whose restart policy is `always` or `unless-stopped`. Rehearsal respects the
user's Colima CPU, memory, and disk settings and never changes them. The generated default
is `false`: start Docker or Colima yourself before a mutating command. Rehearsal preserves
the shared container engine by default.

Colima auto-start also requires its local Docker context and a provably stopped default
profile. An already-running VM with an unavailable Docker daemon is not claimed by
Rehearsal. All runtime actions refuse remote or unverified engine endpoints.

`stopOwnedColimaWhenIdle` is also `false` by default. When both settings are explicitly
enabled, Rehearsal writes an owner-only receipt only after it actually starts Colima. A
later `stop` or `discard` may stop that same Colima boot only after every selected target
has stopped and Docker reports zero running containers across the shared engine. A
missing, malformed, permissive, wrong-project, or prior-boot receipt preserves Colima.
Rehearsal rechecks for running containers immediately before shutdown and preserves a
receipt replaced by another operation. External Docker clients are not coordinated
atomically with that final check; leave engine shutdown disabled when sharing a VM
with other tools.
Docker Desktop and other Docker-compatible engines are never stopped. Containers,
images, networks, volumes, databases, and Storage are never deleted by engine shutdown.

Before a runtime starts, Rehearsal measures the Docker VM disk when the active context is
Colima. It warns at `diskWarningPercent` and refuses to start below
`minimumFreeBytes`, before creating containers. Generated Supabase configs reserve 8 GiB;
generated PostgreSQL configs reserve 2 GiB. Engines that do not expose a portable disk
measurement continue normally and report capacity as unavailable in `environments`.

Choose the smallest reviewed environment that supplies the proof's dependencies:

| Proof needs                                                      | Select                                                                                   | Retained dependencies and boundary                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| SQL migrations, schema, triggers, or sanitized relational data   | `runtime.target: "postgresql"`                                                           | One PostgreSQL container; no native Supabase Auth, Storage, or Data API.                                                                   |
| Supabase Auth, Storage, or Data API behavior                     | `runtime.target: "supabase"` with `supabase.serviceProfile: "application"` (the default) | Keep database, Auth, Storage, PostgREST, gateway, and local mail together. Direct SQL alone does not prove these application-facing paths. |
| Studio, Realtime, Edge Functions, analytics, or image transforms | Supabase with `serviceProfile: "full"`                                                   | Remove Rehearsal's exclusions, retain the application dependencies, and explicitly enable the needed services in the reviewed TOML.        |

The application profile omits Studio, Realtime, Edge Functions, analytics, Vector, and
image transforms. These are reviewed bundles, not permission to trim individual services
with ad hoc CLI flags. Declare what the proof uses through
[`application.requiredServices`](#required-application-services); a conflicting profile
or disabled required service refuses before startup. Profile selection does not change
data retention, shared-engine ownership, or supported-platform boundaries.

Use [resource measurement guidance](runtime-lifecycle.md#reading-resource-measurements)
when comparing profiles. Container samples do not establish a host/VM memory budget.

After each Supabase start, Rehearsal changes only the exact target's containers to
Docker's `no` restart policy. Its database and Storage volumes remain intact,
`rehearsal start` can resume it, and restarting Docker does not silently wake stopped
Rehearsal stacks.

`lifecycle.run` controls what happens to database targets after `run` finishes:
The bounded default `stop-after-run` stops
the targets after proofs, proof failures, or interruption. Opt-in `discard-after-run`
automatically removes the owned disposable runtime and its data volumes instead.
`lifecycle.open` accepts `keep-until-stop`, `stop-on-application-exit` or explicit
`discard-on-application-exit`. Protected targets refuse destructive completion modes.
`stop-on-application-exit` is the bounded default for `open`; explicit `keep-until-stop`
is for an actively owned hands-on session that you finish with `stop`.
Every mode affects
only Rehearsal's configured targets; lifecycle selection does not enable engine shutdown.
The separately opted-in `stopOwnedColimaWhenIdle` policy above is the only guarded Colima
shutdown path. Ordinary stopping keeps database and Storage volumes and all sandbox
edits; it does not reset or discard them.
See [Container runtime lifecycle](runtime-lifecycle.md).

### Foreground application idle shutdown

Idle shutdown is off by default. Enable it only after your application implements
the activity route below; a health check or quiet Docker container is not activity evidence.

```js
lifecycle: {
  open: "stop-on-application-exit",
  openIdleTimeoutSeconds: 900, // 30–86400 seconds; null disables shutdown.
},
application: {
  // Keep your existing start/proof commands and environment mappings.
  readiness: { url: "http://localhost:5175/health", expectedStatus: 200 },
  activity: { url: "http://localhost:5175/rehearsal-activity" },
},
```

The application-owned route must return HTTP 200, `Content-Type: application/json`,
and only these three fields, within two seconds and 4 KiB:

```json
{ "schemaVersion": 1, "busy": false, "activitySequence": 12 }
```

`activitySequence` is a non-negative safe integer. Increase it for every meaningful
user action, API request, authentication or Storage operation, and background task.
Keep `busy: true` while work that must not be interrupted is active. Include browser
interaction that makes no network request, or conservatively report busy. Do not count
Rehearsal's readiness/activity probes themselves. The counter must not reset during
the owned application session, including hot reload. Never return private rows,
credentials, user identifiers, logs or arbitrary extra fields. The app—not a request
parameter—owns the activity facts. This example does not implement that instrumentation.

The activity URL must use the readiness route's exact HTTP(S) loopback origin and an
explicit non-privileged port, without credentials, queries or fragments. Redirects
are refused. `open` polls serially every five seconds only while its owned app session
is active. It requires at least two valid, unchanged, non-busy samples spanning the
entire timeout, measured with a monotonic clock. Busy work or a changed counter restarts
the window. Missing, malformed, failed, oversized or regressed evidence cancels the
window and keeps the sandbox running. A transport that ignores abort/cancellation
disables monitoring for that session rather than accumulating requests; review the
route and reopen explicitly.

An idle close reports `application.stoppedBy` and `application.closeReason` as
`idle-timeout`, not a signal or a successful application proof. It stops only the
owned app process group and applies the configured non-destructive target stop policy.
Database and Storage contents remain. No watcher or daemon survives the foreground
session. Apps unable to provide complete activity evidence should leave the timeout
`null` and use ordinary stop-on-application-exit instead.

`retainBaselineGenerations` controls how many immutable baseline generations survive an
approved `rehearsal refresh` or `rehearsal cleanup`; it must be at least 1. The default, 1,
keeps only the active generation. Set 2 or more to keep earlier generations as rollback
copies. Configurations generated by earlier setup versions set 2; change it to 1 to stop
keeping the extra copy. Refresh shows the exact old generations before confirmation and
never removes the active baseline before its replacement is verified. Runtime deletion
outside refresh and shared-image inspection remain explicit command choices. See
[CLI commands](commands.md).

### Resource review policies

Resource review limits apply to the configured project topology, not the shared Docker
engine. The optional workload queue instead coordinates participating local projects:

```ts
resources: {
  staleAfterSeconds: 3600,
  retainedEnvironmentCount: 2,
  maximumBytes: null,
  cleanupSchedule: "daily-preview",
  workloadQueue: { enabled: true, waitTimeoutSeconds: 30 },
},
```

- `staleAfterSeconds` is a **review cutoff**, measured from container start/stop timestamps.
  It is not application or database idle detection. `null` disables the cutoff. Rehearsal
  never stops an environment merely because this age is exceeded.
- `retainedEnvironmentCount` is an advisory limit of 1–1000 configured environments with
  retained containers or volumes. Exceeding it offers guidance; it never deletes data.
- `maximumBytes` is an optional hard startup limit for the topology's currently measured
  owned data-volume bytes. `null` disables it. A configured limit refuses startup when
  measurements are incomplete or over budget. It does not predict future database growth
  or include shared image layers; stopping a database does not reclaim its stored bytes.
- `cleanupSchedule` is `manual`, `daily-preview`, or `weekly-preview`. A due review is
  shown on the next resource inspection. There is no daemon, operating-system scheduler,
  or automatic deletion. An approved cleanup records an owner-only, project/policy-bound
  review time; ordinary read-only inspection writes nothing.
- `workloadQueue` is optional and off when omitted. With `enabled: true`, participating
  Rehearsal clients serialize their `start`, `reset`, `run` and `migrate` runtime phases
  across projects for the same local OS user, boot and process namespace. Waiting is
  bounded to `waitTimeoutSeconds` (integer 0–300; default 30); zero refuses immediately
  when busy. Ctrl+C cancels the waiting request without interrupting its holder.
  Stop, discard, inspection and cleanup remain available. `open` releases admission
  after startup, before its interactive session; application proofs run outside this
  first lifecycle-only queue. This does **not** measure available RAM, stop existing
  runtimes, limit other tools, or promise an entire Docker/VM memory budget. All projects
  that should cooperate must opt in. Older clients and different OS users/namespaces do
  not participate. Local filesystems with coherent atomic file operations are required;
  this is not a network-filesystem or distributed scheduler.
  Configure it in the source configuration for now; the existing editor field-metadata
  contract is unchanged so older supported Starter clients keep working.

### Measured capacity admission

`resources.capacityAdmission` adds an optional measured headroom check inside that
queue lease. It requires `workloadQueue.enabled: true` and explicit reviewed budgets:

```ts
capacityAdmission: {
  enabled: true,
  hostReserveBytes: 2147483648,
  engineReserveBytes: 536870912,
  maximumRunningContainers: 24,
  targetMemoryBytes: {
    postgresql: 536870912,
    supabaseApplication: 1073741824,
    supabaseFull: 3221225472,
  },
},
```

These are example budgets, not measured requirements or safe defaults for your machine.
Include startup, restore/COPY working memory and the selected workload's peak when setting
budgets. Rehearsal measures host available memory, normal macOS pressure where applicable,
engine available memory and every currently running container before admitting selected
targets. When the engine's running count disagrees with its container list, Rehearsal
measures the containers the list shows as running, as long as the engine's total matches
the complete list, and counts the higher number against `maximumRunningContainers`.
Otherwise it refuses and names both counts. It rechecks the pinned engine before starting. Unknown, stale, incomplete or
insufficient observations refuse the new phase; stop/discard remain available. The first
probe supports an exactly identified local Colima profile with a matching guest daemon
identity. Native Docker on Linux currently refuses this opt-in check: a matching kernel
release and host free memory do not establish daemon/container cgroup headroom. Unknown
VM backends also refuse rather than treating VM capacity as free memory.

This is cooperative measured admission, not an operating-system hard memory limit.
Measurements apply when the lifecycle phase is admitted; later targets pin the same
daemon but do not continuously reserve or remeasure memory.
Unrelated programs can allocate memory after inspection and older/nonparticipating clients
do not obey the queue. No workload is killed, stopped or resized. Omission keeps existing
behavior; `enabled: false` does not accept dormant budgets.

### Verified COPY encoding reuse and baseline sizing

`rehearsal inspect sizing --json` reports the verified baseline's actual bytes/rows and
existing shape-policy bindings, required-goal status and relationship checks. Inspection
never samples rows. Use the existing reviewed shape policy to retain required troublesome
rows, foreign-key closure, privacy cohorts and representative distributions; fewer rows
alone do not prove equivalent fidelity.

The optional `resources.restoreCache` reuses the encoding of sanitized rows for PostgreSQL
COPY, not a live database or a previously migrated target:

```ts
restoreCache: {
  enabled: true,
  maximumBytes: 67108864,
  minimumFreeBytes: 1073741824,
},
```

The private cache lives inside the configured artifact directory. `maximumBytes` bounds
retained cache storage (at most 512 MiB), and `minimumFreeBytes` reserves disk headroom.
The default is off. Each use still verifies the immutable baseline and binds exact source,
privacy-policy, generation, encoder/core version and target. Payload/receipt corruption,
changed inputs, unsafe paths, unavailable space and interrupted/concurrent builders never
justify stale rows or deletion of unrelated files. The cache uses private authenticated
receipts for accidental/tampered cache bytes; it trusts the local account controlling the
baseline and package and is not a boundary against a malicious administrator. Failed reuse
regenerates through the safe full-data path or refuses invalid baseline input. Required
rows, assets, schema and migration history are unchanged.
Runtime output reports `COPY encoding cache: disabled`, `created`, `verified-hit`
or `safe-fallback` after consuming the prepared stream. This identifies the encoding
path, not successful database restoration; require the complete command to succeed
and verify the restored rows separately.

Run `rehearsal workloads` (or `--json`) without Docker to inspect this queue. Waiting
requests whose processes have died can be removed automatically because guarded work
never began. A dead **holder** remains blocking: its child may still be running.
After checking its owned commands and descendants, use the exact digest shown by
inspection with `rehearsal workloads recover --confirm-workloads=<digest>`. Recovery
removes only those reviewed dead-holder metadata records. It never kills a process,
stops a container, removes data or treats age alone as permission to steal admission.
Live owners cannot be recovered, even after a wait expires. Malformed or inaccessible
state refuses admission; it is not silently deleted.

Queue state is private to the local OS user under `~/Library/Application Support/Rehearsal`
on macOS or `~/.local/state/rehearsal` on Linux/WSL, independent of `TMPDIR`. Advanced
launchers can set `REHEARSAL_USER_STATE_DIRECTORY` to one absolute local directory;
every cooperating client must use the same value. Do not delete or move active queue
state. Boot/namespace-separated records are retained, not automatically pruned.

The same directory keeps, under `runtimes-v1`, a record of each Supabase and PostgreSQL
runtime a project starts, which [cleanup](commands.md#clean-up-disk-space) uses to find
earlier runtimes. Deleting a record never removes a runtime; cleanup just stops listing
it.

Project-operation locks and bounded operation activity history default to the OS
temporary directory. From Core 2.7.0, setting
`REHEARSAL_USER_STATE_DIRECTORY` moves them into that directory too, so terminal and
editor clients that share the value also share operation locks. A client using a
different value does not see those locks; do not change the value while a Rehearsal
operation is running.

Temporary files and application processes created by an operation are cleaned up by
that operation's existing ownership boundary. These policies do not turn a persistent
database or Storage volume into a temporary resource.

### Named environment profiles

Profiles are reviewed selections, not new databases or scripts:

```ts
profiles: [
  { name: "Primary sandbox", targets: ["primary"] },
  {
    name: "Complete application",
    targets: ["primary", "publication-api"],
    applicationUrl: "http://localhost:5175",
  },
],
```

Every target must already be declared in this config. Names are unique, single-line text
of at most 80 characters; at most 20 profiles are allowed. The optional application URL
must be loopback-only. Selecting a profile is read-only. Review the exact target and
command before starting, resetting, or deleting anything.

### Reviewing endpoints in a multi-target project

Application, readiness and named-profile URLs cannot use a database, API or Studio
port from **any** target in the selected configuration graph. Rehearsal checks this
before runtime startup. Targets may share an application URL when its port does not
belong to a native database service; a display profile does not start a second app.

`rehearsal configuration review --proposal=proposal.json --json` validates a proposed
literal change without writing configuration or executing the proposed commands.
The proposal contains `schemaVersion: 1`, the active file's `sourceSha256`, and a
`changes` array of `{ path, value }` entries. When reviewing a dependent config with
`--config`, also include `topologyConfigPath` in the proposal, for example:

```json
{
  "schemaVersion": 1,
  "sourceSha256": "COPY_THE_DEPENDENT_FILE_FINGERPRINT_FROM_CONFIGURATION",
  "topologyConfigPath": "rehearsal.config.mjs",
  "changes": [
    {
      "path": "application.readiness.url",
      "value": "http://localhost:5175/health"
    }
  ]
}
```

The parent must be an explicit project-local regular file and must actually declare
the edited target. Rehearsal substitutes the proposed values in memory, checks them
against every declared service port, and refuses concurrently changed graph files.
It never guesses a parent from unrelated configs. Without `topologyConfigPath`,
validation covers only the selected config and the dependents that it declares.
The result names the checked target set; it is not a runtime or login test.
Configuration metadata advertises
`patchContract.dependentTargetReview: "explicit-topologyConfigPath"`. Editor clients
send the optional parent field only when that capability is present; older contract-1
packages retain their original proposal format.

### Required application services

`application.requiredServices` names the services the proof actually needs. Supported
names are `database`, `auth`, `storage`, `postgrest`, `gateway`, `mail`, `studio`,
`realtime`, `edge-functions`, `analytics`, and `image-transforms`. PostgreSQL supplies
only `database`; Supabase's `application` profile omits the last five. A conflicting
declaration fails configuration validation before any runtime starts. Use `full` when
those excluded services are under test. An omitted list remains compatible, but cannot
prove that an undeclared application dependency is safe to exclude.

For a declared Supabase service, its matching section in the reviewed local TOML must
also have exactly one `enabled = true`. `full` removes Rehearsal's exclusion list; it
does not silently enable features you disabled in the template. For example, a Realtime
proof needs both `serviceProfile: "full"` and `[realtime]` with `enabled = true`.

## Dependent databases

Use `dependentTargets` when one local application needs another database, such as a
publication or read-model database:

```ts
dependentTargets: [
  {
    name: "publication-api",
    configPath: "rehearsal.publication.config.mjs",
    prepareCommand: "npm run rehearsal:prepare-publication",
  },
],
```

The referenced file is an ordinary complete Rehearsal config. Give it its own runtime
project ID, ports, application environment file, privacy policy file, and artifact
folder ending in `.rehearsal`, for example
`infrastructure/rehearsal/publication/.rehearsal`. Create and review its baseline
separately.

The easiest starting point is to copy the generated primary config, then change the
project name, migration folder, artifact folder, environment file, privacy policy file,
runtime project ID, ports, and proof command. Keep the same fail-closed safety settings. Omit
`prepareCommand` when the dependent baseline is already ready to test. Rehearsal never
copies rows between databases automatically. A dependent Supabase target also needs its
own local `rehearsalConfig` file with matching dedicated ports. Preparation must be safe
to rerun because `run`, `reset`, and `migrate` each invoke it after the databases are
ready.

When `baseline draft` supports the dependent's target, it can draft that database's
first baseline from its migrations. Give the draft the dependent's config:

```bash
npx @rehearsal-db/core baseline draft --config=rehearsal.publication.config.mjs --through=<migration>
npx @rehearsal-db/core baseline draft --config=rehearsal.publication.config.mjs --through=<migration> --write
```

Its records and ledger go to `rehearsal/publication/`, a folder named after the config
file, so they never replace the primary's drafted files in `rehearsal/`; see
[Drafts for another config](baselines.md#drafts-for-another-config). Then run the
`baseline create` command the draft prints, which names the same config. For records
and a ledger you prepared yourself, give their paths:

```bash
npx @rehearsal-db/core baseline create \
  --config=rehearsal.publication.config.mjs \
  --records=path/to/publication-data.ndjson \
  --ledger=path/to/publication-ledger.json
```

The primary `doctor`, `explain`, `candidates`, lifecycle, and cleanup commands then cover
the whole stack. Rehearsal restores and migrates the primary target first, followed by
dependents in the listed order. For `run`, `reset`, and `migrate`, it next runs each
`prepareCommand`. On `run`, it executes each dependent config's
`application.proofCommand` before the primary proof. `stop` and `discard` run in reverse
order. Cleanup verifies every target's exact preview before removing any selected
resource.

Legacy preparation commands receive paths—not credentials—in environment variables:
`REHEARSAL_PRIMARY_ENV_FILE` and
`REHEARSAL_DEPENDENT_<UPPERCASE_NAME>_ENV_FILE`. New integrations should prefer an
already prepared dependent baseline or the package's declarative source/privacy
workflow. `prepareCommand` remains compatible for existing projects but is ordinary
project code and must be reviewed. Nested dependencies are rejected.

The dependent proof must include at least one known successful lookup and appropriate
negative controls, such as unauthorized, malformed, withheld, or missing records. A
response that merely avoids a server error does not prove that eligible data was
published or can be found.

## Supabase authentication

Rehearsal can configure a Google or GitHub OAuth connection in its disposable local
Supabase runtime. Declare the provider and the names of its credential variables:

```ts
authentication: {
  enableLocalSignup: true,
  environmentFile: ".env.rehearsal-service.local",
  providers: [
    {
      name: "google",
      clientIdEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_ID",
      clientSecretEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_SECRET",
      skipNonceCheck: false,
      emailOptional: false,
    },
  ],
},
```

Create the ignored file, add the values, then restrict it to your account:

```dotenv
REHEARSAL_GOOGLE_CLIENT_ID=your-local-oauth-client-id
REHEARSAL_GOOGLE_CLIENT_SECRET=your-local-oauth-client-secret
```

```bash
chmod 600 .env.rehearsal-service.local
```

Register `http://127.0.0.1:<apiPort>/auth/v1/callback` with the provider, using the
`runtime.apiPort` value from this config. `rehearsal explain` also prints the exact URL.
Rehearsal writes that callback and `env(...)` references into the disposable runtime; it
never copies credential values into tracked configuration. Use `name: "github"` and
distinct GitHub variable names for GitHub. Duplicate providers, reused variable names,
unsupported providers, extra keys, and a template that already owns the same provider
are refused. This follows Supabase's documented
[`env()` configuration pattern](https://supabase.com/docs/guides/local-development/managing-config).

Keep these addresses distinct:

- `runtime.applicationUrl` is the browser address to open.
- `application.readiness.url` is the app's separate health route; changing the browser
  address must not erase its health path.
- The application return URL, such as `http://localhost:5175/auth/callback`, belongs
  to your application's ordinary sign-in flow.
- The provider callback is the derived API address
  `http://127.0.0.1:<apiPort>/auth/v1/callback`; it is not an editable app-return path.

When changing app host, port or return path, review your app's own redirect setting
and the dedicated Supabase template's `[auth] site_url` and `additional_redirect_urls`
together. Keep every redirect local and list only intended app-return addresses. Keep
the provider console registered to the derived API callback. Rehearsal copies the
reviewed template into the disposable runtime; editing a browser URL does **not**
silently rewrite tracked Auth settings, your dev command, or provider-console entries.
Review those explicit edits before restarting the sandbox, then test a fresh login.

`enableLocalSignup: true` explicitly acknowledges that disposable local Auth may create
the temporary user returned by OAuth. Rehearsal changes the generated runtime copy only;
the tracked Supabase template and every hosted project remain unchanged.

The older `serviceEnvironmentFile`, `serviceEnvironmentVariables`, and
`safety.authenticationProviders` fields remain compatible for projects that manually
own their Supabase provider TOML. Do not combine those fields with the declarative
`authentication` block.

To migrate a manual Google or GitHub setup, replace those three legacy config fields
with the `authentication` block together. The tracked Supabase template may keep its
existing provider section: Rehearsal replaces a compatible legacy section only in the
generated disposable runtime copy. The section may contain `enabled`, `client_id`,
`secret`, `redirect_uri`, `skip_nonce_check`, and `email_optional`. The latter two must
match the explicit `skipNonceCheck` and `emailOptional` declarations, which default to
`false`. Keep them false unless the provider integration has a reviewed need; Supabase
warns in its [CLI configuration reference](https://supabase.com/docs/guides/local-development/cli/config#auth.external.provider.skip_nonce_check)
that skipping nonce validation reduces replay protection. Unknown settings,
duplicate sections, nested provider tables, or mismatched options fail
`rehearsal doctor` before reset. Rehearsal never edits the tracked template during this
transition.

Provider connection and copied-account association are separate. This block lets the
ordinary application sign-in reach local Auth. An optional `identityPolicy` decides
whether that verified local identity may claim a reviewed copied account.

The VS Code **Data & auth** review consumes `explain --json`'s optional
`authenticationReview`. It distinguishes enabled, disabled and unknown public settings,
shows the exact local callback, and identifies unsupported providers without guessing.
Email/password state and TOTP enrollment/verification come only from unambiguous public
boolean declarations in the tracked local Supabase template. No credential or `.env`
value is read for this review.

These are configuration facts, not a successful login or security test. Fresh sign-in,
identity conflicts and idempotence, refresh, restart persistence, role/RLS isolation,
account blocking, actual MFA enforcement and reset-invalidated sessions still need their
own observed proofs. Plain PostgreSQL has no native Supabase Auth service; its application
owns authentication.

## Safety fields

Version 1 accepts loopback runtime URLs only. `hostedAccess` can only be `disabled`, and
`outboundNetwork` can only be `deny`. Common hosted Supabase and PostgreSQL credentials
are quarantined from child processes. These fields are fail-closed configuration rules,
not a host firewall: trusted project proof commands and runtime adapters remain ordinary
local code and must be reviewed. There is no force flag to weaken the configuration
rules.

## Ports and project identity

`runtime.displayName` is a friendly single-line label of up to 100 characters. It defaults
to the project name and never changes `projectId`, Docker names, labels, or ports.
`runtime.protected` defaults to `false`. Set it to `true` to pin the sandbox against
`run`, `reset`, `migrate`, `discard`, and runtime cleanup; start/stop still preserve its data.
The VS Code Local Resources manager reviews an exact diff before changing either value.
See [Local Resources](runtime-lifecycle.md#local-resources-manager) for image and volume rules.

Use unique, non-privileged ports that do not overlap. `projectId` accepts lowercase
letters, numbers, and hyphens: 2–40 characters for Supabase, 2–52 for MySQL, 2–50 for
MariaDB, or 2–63 for PostgreSQL.
It labels the local Docker resources so cleanup targets only this exact project.
Overlong configured IDs are refused before a provider starts; Rehearsal never truncates
them or adopts resources using a shortened prefix. Review existing resources before
changing a configured ID, and use a distinct reviewed identity for a new disposable
runtime rather than assuming that a renamed config owns old containers or volumes.

For new setup only, the generated `<project-name>-rehearsal` ID stays unchanged when it
fits the selected provider. Longer new IDs use a readable prefix and a deterministic
hash suffix within that provider's limit. Setup uses the same exact ID in the generated
Rehearsal config and Supabase TOML. Existing configuration files are never rewritten.

Application and readiness URLs must use a different port from the configured database,
API, and Studio services. Editing a URL does not rewrite your framework's development
script or make it listen on that port. Update the project-owned command consistently;
Rehearsal refuses an occupied application port rather than taking over an unknown process.

## Database runtime

`runtime.target` selects the isolated database driver. It is optional in existing
configurations and currently defaults to `"supabase"`, so upgrading does not change an
existing project's behavior. Unknown targets are rejected before any runtime action.

For ordinary PostgreSQL, use `postgresql` instead of `supabase`:

```ts
postgresql: {
  migrationDirectory: "database/migrations",
  runtimeWorkdir: ".rehearsal/runtime",
  image: "postgres:17-alpine",
  database: "postgres",
  user: "postgres",
},
runtime: {
  target: "postgresql",
  applicationUrl: "http://localhost:5175",
  projectId: "example-app-rehearsal",
  databasePort: 58322,
},
```

The image must be an official versioned Alpine PostgreSQL image and must already exist
locally. Rehearsal runs it with `--pull=never`, publishes it only on `127.0.0.1`, and
creates a fresh random runtime password in owner-readable ignored files. It manages only
the exactly named container and volume carrying the matching project label.
Plain PostgreSQL does not restore Supabase Storage assets or synthesize Supabase Auth
users.

Declarative runtime policies are preferred for supported schema prerequisites and
checks. Existing project-owned adapters remain compatible but do not replace the
database driver.

### SQLite in Core 2.3.0

Core 2.3.0 adds explicit `runtime.target: "sqlite"` and a
`sqlite` configuration block. It uses a separate owned file without Docker or a
database port. From Core 2.8.0, `setup` and `init` detect a SQLite project and
draft this block with `CHECK` comments. Review the source file, SQL directory and
application file-path mapping, and write the privacy policy yourself. See the
[SQLite guide](sqlite.md#configuration) for a complete example. SQLite projects
and the `try` sample need a [supported Node.js 24 or 26 build](sqlite.md#requirements)
with compatible SQLite, plus `lsof` and `ps`.

### MySQL

From Core 2.20.0, `runtime.target: "mysql"` and a `mysql` block run plain SQL
migrations on a disposable MySQL 8.4 container. Rehearsal never infers MySQL from a
project's files: `setup --target=mysql`, or choosing MySQL in the guide, drafts the
block with `CHECK` comments.

```ts
mysql: {
  migrationDirectory: "database/migrations",
  runtimeWorkdir: ".rehearsal/runtime",
  database: "app",
  user: "rehearsal",
  sqlMode: "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION",
  collation: "utf8mb4_0900_ai_ci",
  bufferPoolMiB: 128,
},
runtime: {
  target: "mysql",
  applicationUrl: "http://localhost:5175",
  projectId: "example-app-rehearsal",
  databasePort: 58322,
},
```

Only `migrationDirectory` is required. `database` and `user` take lowercase letters,
digits and underscores; `user` can't be `root`, and `database` can't name one of MySQL's
own schemas. `sqlMode` lists MySQL 8.4 modes separated by commas, `collation` names a
`utf8mb4` collation and `bufferPoolMiB` is 32 to 1024. A baseline records the `sql_mode`
and collation, and a rehearsal refuses a server that differs. The image is the pinned
`mysql:8.4` digest the [MySQL walkthrough](mysql.md#what-you-need) names; it has no
setting.

From Core 2.21.0, `migrationFormat` reads Prisma Migrate folders
(`{ kind: "prisma" }`) or Drizzle Kit files (`{ kind: "drizzle" }`) in
`migrationDirectory`. Rehearsal applies their SQL itself and writes the tool's own
`_prisma_migrations` or `__drizzle_migrations` rows. Leave it out for plain SQL files;
dbmate, golang-migrate, Flyway and D1 are refused. See
[Prisma and Drizzle migrations](mysql.md#prisma-and-drizzle-migrations).

From the same release, `migrationTool` runs a project's own Knex or TypeORM migrations
instead, in the isolated worker: exact Knex 3.3.0, or TypeORM 1.1.4 or 0.3.31, with
mysql2 3.25.0. It can't be set together with `migrationFormat`. See
[Knex on MySQL and MariaDB](#knex-on-mysql-and-mariadb) and
[TypeORM on MySQL and MariaDB](#typeorm-on-mysql-and-mariadb).

`runtime.apiPort`, `runtime.studioPort`, `preparation`, `runtimePolicy`,
`identityPolicy`, `application.runtimeAdapter`, `resources.restoreCache` and
`resources.capacityAdmission` are refused for MySQL. See the
[MySQL walkthrough](mysql.md) for the application variables, baselines and failure
recovery.

### MariaDB

From Core 2.20.0, `runtime.target: "mariadb"` and a `mariadb` block
run plain SQL migrations on a disposable MariaDB 11.8 container. MariaDB is its own
target, not a MySQL alias: Rehearsal never infers it from a project's files, and a
baseline made on one engine is refused by the other. `setup --target=mariadb`, or
choosing MariaDB in the guide, drafts the block with `CHECK` comments.

```ts
mariadb: {
  migrationDirectory: "database/migrations",
  runtimeWorkdir: ".rehearsal/runtime",
  database: "app",
  user: "rehearsal",
  sqlMode: "STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION",
  collation: "utf8mb4_uca1400_ai_ci",
  bufferPoolMiB: 128,
},
runtime: {
  target: "mariadb",
  applicationUrl: "http://localhost:5175",
  projectId: "example-app-rehearsal",
  databasePort: 58322,
},
```

The block takes the same settings as `mysql`, with MariaDB's defaults. `sqlMode` lists
MariaDB 11.8 modes; the modes that switch MariaDB's parser to another dialect, such as
`ORACLE`, are refused. `projectId` may be up to 50 characters. The image is the pinned
`mariadb:11.8` digest the [MariaDB section](mysql.md#mariadb) names; it has no setting.
The same settings as for MySQL are refused. `migrationFormat` reads Prisma and Drizzle
migrations as it does for MySQL: MariaDB projects name Prisma's `mysql` provider and
Drizzle's `mysql` dialect. `migrationTool` runs Knex or TypeORM migrations as it does
for MySQL, with the same mysql2 driver.

### Migration tool detection

**Core 2.11.0 and earlier.** For supported PostgreSQL tools, set
`postgresql.migrationTool` and `postgresql.migrationDirectory` yourself. Follow the
example for [Prisma 7](prisma-7.md), [Prisma 8 RC](prisma-8.md),
[Drizzle](drizzle.md) or [Knex](knex.md).

**Core 2.12.0 and later.** `setup` and `init` draft these settings using the project
files below.

| Tool     | Found from                                                                                                            | Migration folder                                                                    |
| -------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Prisma 7 | `prisma/migrations`, unless `schema.prisma` or `migration_lock.toml` names a database other than PostgreSQL           | `prisma/migrations`                                                                 |
| Prisma 8 | a Prisma 8 version in `package.json`, a contract file, or `migrations/app` with `migrations/snapshots`                | `migrations`                                                                        |
| Drizzle  | `meta/_journal.json` in the `out` folder of `drizzle.config.*` (or `drizzle`), unless its `dialect` is not PostgreSQL | that folder                                                                         |
| Knex     | `knex` in `package.json`, unless a non-PostgreSQL driver is listed without `pg`                                       | the first of `migrations`, `database/migrations`, `db/migrations` with `.cjs` files |
| TypeORM  | `typeorm` in `package.json`, unless a non-PostgreSQL driver is listed without `pg`                                    | the first folder of compiled migrations, as described below                         |

TypeORM detection needs Core 2.18.0 or later. Setup proposes the first
folder holding a compiled `<13-digit timestamp>-<Name>.js`, `.cjs` or `.mjs` migration
and no `.ts` file. It checks the build folders `dist/migrations`, `dist/src/migrations`,
`dist/db/migrations`, `dist/database/migrations`, `build/migrations` and
`build/src/migrations` first, then `src/migrations`, `src/db/migrations`,
`src/database/migrations`, `migrations`, `db/migrations` and `database/migrations` for
projects written in JavaScript. When it finds only TypeScript migrations, its CHECK note
asks you to build first. The proposed `version` is the installed TypeORM when that is
1.1.4 or 0.3.31; otherwise it's the supported release in the same line, 0.3.31 for 0.x
and 1.1.4 for anything else, and the note names the mismatch.

The settings are active only when exactly one tool is found and each of its packages
is installed at the exact version Rehearsal supports, in a layout a run accepts (see
[package managers](#package-managers)). Otherwise setup leaves `migrationTool`
commented out with a CHECK note that names the missing, unsupported or mismatched
packages, and it never chooses between several tools. Supabase
projects keep `supabase/migrations`.

On MySQL and MariaDB, from Core 2.22.0,
`setup --target=mysql` and `--target=mariadb` draft [Knex](#knex-on-mysql-and-mariadb)
and [TypeORM](#typeorm-on-mysql-and-mariadb) the same way, with mysql2 3.25.0 in place
of pg: each is found from `package.json` unless a driver for another database is listed
without `mysql2`, and its folder as in the table. Prisma or Drizzle files for MySQL count
as a tool there too. With more than one, setup writes none of their settings and names
them in a CHECK note. On Core 2.21.0, write the `migrationTool` block yourself.

Detection reads file and folder names, `package.json`, `prisma/schema.prisma`,
`prisma/migrations/migration_lock.toml` and `drizzle.config.*` as text, and the `name`
and `version` fields of each installed package's own `package.json`. It never runs
project code or tool configuration and never reads `.env` files.
[`discover`](commands.md#smart-project-discovery) reports the same result for
PostgreSQL.

### Migration format detection

From Core 2.17.0, `setup` and `init` also recognize dbmate,
golang-migrate and Flyway folders and draft `migrationDirectory` and
[`migrationFormat`](#dbmate-migrations). Rehearsal applies these formats' SQL itself, so
no tool or package needs to be installed. Setup looks in `db/migrations`,
`database/migrations`, `migrations`, `db/migration`, `src/main/resources/db/migration`
and `sql`.

| Format         | Found from                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------- |
| dbmate         | a `.sql` file whose name starts with a number and has a `-- migrate:up` line near its start |
| golang-migrate | `.up.sql` or `.down.sql` files whose names start with a number                              |
| Flyway         | `.sql` files named `V<version>__`, `U<version>__` or `R__`                                  |

When exactly one format is found and no migration tool is, setup adds its settings.
When a rehearsal would refuse the folder's file names, for example sequential
golang-migrate versions or a Flyway `R__` file, setup still adds them with a CHECK note
that gives the reason. When more than one tool or format is found, setup adds none of
their settings and a CHECK note names them. For Flyway, add
[`transactionalLock: false`](#flyway-migrations) yourself if the project sets
`flyway.postgresql.transactional.lock=false`.

When the project also has a [SQLite file](sqlite.md#configuration) and no PostgreSQL
package or migration tool, a dbmate or Flyway folder makes setup choose SQLite and write
the same two settings in the `sqlite` block, as in
[dbmate with SQLite](#dbmate-with-sqlite) and [Flyway with SQLite](#flyway-with-sqlite).
The file-name check then follows the SQLite rules, which keep only letters, digits,
underscores and hyphens in a name, and refuse a Flyway subfolder. golang-migrate files
keep setup on PostgreSQL, because Rehearsal reads them for PostgreSQL only.

Format detection reads file names, and for dbmate the first 64 KiB of up to 20 files. It
never reads dbmate, golang-migrate or Flyway configuration, so a folder set only there
isn't found. Folders reached through a link and folders with more than 500 entries are
skipped. [`discover`](commands.md#smart-project-discovery) reports the same result.

From Core 2.19.0, `setup` and `init` also recognize a Cloudflare D1
project: a `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` that declares
`d1_databases`. Setup reads only the first of these files, as wrangler does, as text and
without running it, and looks only for `d1_databases`, `migrations_dir`,
`migrations_table` and `migrations_pattern`; no other value is kept. A D1 project always
gets the SQLite target and the [D1 settings](#cloudflare-d1-migrations):
`migrationDirectory` from `migrations_dir`, `migrations` by default, and
`migrationFormat: { kind: "d1" }`. `sourceDatabase` is the local D1 file under
`.wrangler/state/v3/d1/miniflare-D1DatabaseObject/`; when there is none yet, a CHECK note
asks you to run `wrangler d1 migrations apply <binding> --local` once. Setup also maps
`DATABASE_PATH` to the sandbox and adds a CHECK note on the proof command, because
`wrangler dev` opens its own copy of the database. A binding that sets
`migrations_table` or `migrations_pattern`, more than one `migrations_dir`, a folder
outside the project and file names a rehearsal refuses all keep the settings with a
CHECK note that gives the reason. `discover` doesn't report D1 projects yet.

From Core 2.19.0, a `drizzle.config.*` that sets `dialect: "sqlite"`
or `dialect: "turso"` gets the SQLite target and the
[Drizzle settings](#drizzle-with-sqlite): `migrationDirectory` from `out`, `drizzle` by
default, and `migrationFormat: { kind: "drizzle" }`, once that folder exists. Setup reads
the configuration as text without running it and keeps only its dialect, driver, `out`
and the kind and local path of `dbCredentials.url`. A local file there, with or without
`file:`, becomes `sourceDatabase`; a path outside the project, a value read from the
environment and a remote libSQL or Turso URL are not used, and a remote URL adds a CHECK
note instead, without the URL. A folder a rehearsal would refuse keeps the settings with
a CHECK note that gives the reason. A configuration with `driver: "d1-http"`, or a
project wrangler configures for D1, gets the [D1 settings](#cloudflare-d1-migrations)
instead, because wrangler applies those files.

From Core 2.21.0, setup also chooses the
[driver](#drizzle-with-sqlite) for a configuration that sets `dialect: "sqlite"` and no
`driver` of its own, where `drizzle-kit migrate` uses `@libsql/client` when it is
installed and `better-sqlite3` otherwise. When `package.json` lists `better-sqlite3` and
not `@libsql/client`, setup adds `driver: "better-sqlite3"` to `migrationFormat`. When
it lists both, setup keeps libsql. Either way a CHECK note says what it found and how to
choose the other driver, because setup doesn't read the code that calls the migrator.
Nothing is added for the `turso` dialect, a configuration that names a driver, or a
project with neither package.

From Core 2.19.0, a Prisma schema whose datasource sets
`provider = "sqlite"` gets the SQLite target and the
[Prisma settings](#prisma-migrate-with-sqlite) once its migrations folder exists:
`migrationDirectory` from `migrations.path` in `prisma.config.*`, or the `migrations`
folder beside the schema, and `migrationFormat: { kind: "prisma" }`. Setup reads
`prisma.config.ts`, `.mts`, `.cts`, `.js`, `.mjs` or `.cjs` at the project root and the
schema it names, `prisma/schema.prisma` by default, as text without running them, and
keeps only the provider, the schema and migrations paths and the local path of a `file:`
URL. That file becomes `sourceDatabase`: the datasource URL in `prisma.config.*` is taken
from the project root, and a Prisma 6 `url` in the schema from the schema's folder. A path
outside the project and a value read from the environment are not used. A folder a
rehearsal would refuse keeps the settings with a CHECK note that gives the reason. A
Prisma folder whose schema names another provider, or none, is named but not used.

### Package managers

Rehearsal runs Prisma, Drizzle and Knex from the packages installed in your project,
after checking them, so how you install them matters.

| Package manager | Works with Rehearsal                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm             | Yes.                                                                                                                                                                                       |
| pnpm            | Yes. Its default linked installs need Core 2.13.0 or later; `node-linker=hoisted` works on any version.                                                                                    |
| Bun             | Yes. Bun links packages in a workspace, which needs Core 2.13.0 or later; a single project gets real folders.                                                                              |
| Yarn            | With `nodeLinker: node-modules`, or `nodeLinker: pnpm` on Core 2.13.0 or later. Not with Plug'n'Play, Yarn's default. Prisma needs [peer dependencies](#yarn-and-peer-dependencies) added. |

**Yarn Plug'n'Play** keeps packages in zip archives instead of `node_modules`, so
Rehearsal can't check them and refuses to run. Add this line to `.yarnrc.yml`, then run
`yarn install`:

```yaml
nodeLinker: node-modules
```

**How links are followed.** pnpm, Bun and Yarn's pnpm linker keep each package once in
a store folder inside `node_modules` (`.pnpm`, `.bun` or `.store`) and link it in by
name. On Core 2.13.0 or later, Rehearsal follows a link only when it sits in a
`node_modules` folder in your project, its target is a relative path that reaches a real
folder in one step, and that folder is inside your project's store. It checks the real
folders, which are what Node loads. Any other link is refused, including one into a
store outside the project, such as pnpm's global virtual store. Each link is part of
the toolchain fingerprint and is checked again with the files, so a link that changes
during a run stops it the same way a changed file does.

**Workspaces.** The packages must be installed inside the project folder. Packages
installed only at a workspace root above the project count as outside it, with any
package manager.

#### Yarn and peer dependencies

Yarn doesn't install peer dependencies; npm, pnpm and Bun do. Rehearsal checks every
package a migration tool can load, so it refuses a toolchain whose packages require one
that isn't installed. Drizzle and Knex need nothing extra. Prisma 7 and Prisma 8 do: for
example, Prisma 7's packages require `react`, and Prisma 8's require
`@prisma/cli-engine`. On Core 2.13.0 or later, setup, `discover` and the refusal name
the missing packages and the `yarn add` command that installs them. Earlier versions
refuse with a general toolchain error.

### Native Prisma migrations

Core 2.1 adds opt-in Prisma Migrate 7.10.1 history for PostgreSQL. Existing SQL
configurations keep their behavior. Visual review requires Starter 0.1.26 or later
with explicit native-history capability; older strict clients may refuse format 3.

```ts
postgresql: {
  migrationDirectory: "prisma/migrations",
  migrationTool: {
    kind: "prisma",
    version: "7.10.1",
    packageDirectory: "node_modules/prisma",
  },
},
```

Install that exact Prisma version in the consuming project with any
[supported package manager](#package-managers). Rehearsal does not install it,
generate Prisma Client, execute the project's Prisma configuration or load its
environment files. Execution requires Node 22.12+ in the 22 series, 24 or 26.

**Prisma 7 SDK dependency maintenance.** Upstream `@prisma/config@7.10.1`
pins `effect@3.20.0`, which is affected by the high-severity
[Effect ReDoS advisory GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw).
The advisory identifies `3.22.1` as the patched version. Upstream `prisma@7.10.1` also
depends on `mysql2@3.24.4`, which is affected by the high-severity
[mysql2 SQL injection advisory GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9);
its patched version is `3.25.0`. Prisma installs `mysql2` whichever database the project
uses, so the audit reports it for PostgreSQL projects too. The reviewed security-maintenance
profile retains Prisma **7.10.1** with these scoped npm overrides, qualified on
PostgreSQL 17 / Ubuntu 24.04 x64 / Node 24:

```json
{
  "overrides": {
    "@prisma/config@7.10.1": {
      "effect": "3.22.1"
    },
    "prisma@7.10.1": {
      "mysql2": "3.25.0"
    }
  }
}
```

Merge those entries into the application's npm-root `package.json` overrides; keep
other entries and the existing lockfile. With npm, update the lock without running
install scripts:

```sh
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
```

Other package managers spell the same overrides and lock-only update differently:

| Package manager | Overrides in `package.json`                                                                               | Update the lock without scripts                 |
| --------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| pnpm            | `"pnpm": { "overrides": { "@prisma/config@7.10.1>effect": "3.22.1", "prisma@7.10.1>mysql2": "3.25.0" } }` | `pnpm install --lockfile-only --ignore-scripts` |
| Yarn            | `"resolutions": { "@prisma/config@npm:7.10.1/effect": "3.22.1", "prisma@npm:7.10.1/mysql2": "3.25.0" }`   | `yarn install --mode=update-lockfile`           |
| Bun             | the npm `overrides` entries above                                                                         | `bun install --lockfile-only --ignore-scripts`  |

Review the manifest and lockfile diff before applying the reviewed lock through the
project's normal npm installation workflow, with scripts still disabled. This does
not provision Prisma's engine: review any required engine install/rebuild script
separately before explicitly running it. Check the resulting application dependency
tree with `npm audit --audit-level=high` and `npm audit signatures`; do not use a
blanket forced upgrade to replace the pinned Prisma version. Rehearsal does not
edit the application's SDK, override, lockfile or engine installation automatically.

A dependency update changes the reviewed SDK fingerprint and candidate approval
digest: review the patched installation again before execution. Unchanged format-3
baseline history is still checked against the exact migrations, Prisma version,
provider and `migration_lock.toml`. A dependency-only patch does not itself require replacing
the baseline or discarding retained data. See [why historical migrations are
locked](baselines.md#why-historical-migrations-are-locked).

Keep `migration_lock.toml` with PostgreSQL provider and the original
`<14-digit-version>_<name>/migration.sql` files. Baseline creation takes explicit
local records and a successful native ledger export containing `migration_name`,
`checksum`, `finished_at` and `rolled_back_at`. For a first baseline from synthetic
data, [`baseline draft`](baselines.md#draft-the-first-baseline) writes both. Hosted
preparation and Storage are outside this workflow's scope. Baseline format 3 retains the exact native history;
formats 1 and 2 are not converted automatically.

Migration versions must be unique. Missing, divergent, incomplete, failed or
rolled-back history is refused rather than reordered or repaired. The installed
Prisma package, engine and resolved runtime dependencies must remain regular files
inside the consuming project. Links are followed only as described in
[package managers](#package-managers); other links and escaping paths are refused.

Review binds the ordered files and installed toolchain before `migrate deploy`
targets the ownership-proven local PostgreSQL database. This checks migration
history; it does not establish that the physical schema has no drift. A native
failure, cancellation or timeout preserves the data volume and blocks automatic
resume. Inspect the retained recovery state before choosing explicit `reset`,
which replaces that disposable sandbox from its baseline. No automatic SQL rollback
or migration-history repair is promised.

The initial qualification target is PostgreSQL 17 on Ubuntu 24.04 x64 with Node 24.
Core's general platform checks do not qualify the Prisma SDK on other hosts.
Complete dependency fingerprinting can be slow on large installations or external
filesystems; no cached approval replaces fresh review.

### Native Prisma 8 migrations

Core 2.4.0 and Starter 0.1.31 add a separate `prisma8Migrations: 1`
capability. Existing Prisma Migrate 7.10.1 configuration and format-3 baselines
remain supported and are never converted automatically.

Core 2.4.0 was published December 3, 2026. This profile's native qualification is
**PostgreSQL 17 / Ubuntu 24.04 x64 / Node 24**, with **VS Code 1.143.0** for
installed Starter 0.1.31 review. This does not qualify macOS, native Windows, WSL 2
or other SDK/host combinations for the Prisma 8 path. Consult the
[channel-specific release snapshot](capabilities.md#published-release-snapshot).

Prisma 8 is currently a release candidate. The reviewed protocol is
`@prisma/orm-toolchain@8.0.0-rc.25` and `@prisma/orm-postgres@8.0.0-rc.25`
(the Prisma CLI wrapper has a separate version). Use the exact reviewed packages
already installed in the application; Rehearsal never downloads a migration SDK.
The SDK requires Node 22.18+, 24.11+, or the supported Node 26 line. The resolved
SQL family, PostgreSQL target and framework must also be 8.0.0-rc.25;
dependency overrides selecting another protocol are refused.

Select it explicitly in a PostgreSQL config:

```js
postgresql: {
  migrationDirectory: "migrations",
  migrationTool: {
    kind: "prisma8",
    ormVersion: "8.0.0-rc.25",
    packageDirectory: "node_modules/@prisma/orm-toolchain",
    postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
    contractFile: "src/prisma/contract.json",
  },
},
```

Keep the ordinary configured migration directory pointed at Prisma 8's
`migrations` root, containing `app/<name>/migration.json`, `ops.json`, and
`snapshots/<storage-hash>/contract.json`. Compile the contracts and review the
migration with Prisma first. Rehearsal does not load `prisma.config.ts`, execute
`migration.ts`, or translate the graph into timestamped SQL migrations.

The initial executable profile accepts one connected, advancing linear PostgreSQL
application graph from the empty origin. It refuses branches, cycles, disconnected
history, extension spaces, invariant routes, zero-operation/data-only self edges,
ref policy changes, and unreviewed SDK versions. SQL Insights, impact analysis,
compiled-source navigation, hosted preparation and Supabase Storage are outside
this profile. Unknown or unsupported input refuses before migration dispatch.
The existing lowercase SQL identifier rules still apply to sanitized tables and
columns; map Prisma model storage names accordingly.

Create the baseline with the existing local records/ledger workflow. Local
`baseline prepare` reviews these files and prepares the policy with the native
hash cutoff; `baseline create` validates the complete applied graph before
activation. Hosted-source preparation is not supported by this profile. The reviewed
ledger JSON has a `marker` object with `space: "app"`, `core_hash`, `profile_hash`
and `invariants: []`, plus `meta: {}` (or `null`) to confirm default database
policies, and a `ledger` array ordered by database ledger ID. Nonempty marker
metadata/policies are not supported in this profile. Each row
contains `space`, `migration_name`, `migration_hash`, `origin_core_hash` and
`destination_core_hash`. The pinned database writer's `"empty"` origin is
normalized to `null`. The complete source graph must already be applied, because the
compiled head contract and refs name the newest migration and Rehearsal does not rewrite
them to stop earlier. A ledger that leaves migrations pending is refused with that
reason, so the [GitHub Action](ci.md#migration-tools) cannot rehearse a pull request that
adds a Prisma 8 migration. The policy cutoff is
`{kind: "prisma8", migrationHash: "<64 lowercase hex>", to: "<64 lowercase hex>"}`.

The [format-7 baseline contract](baselines.md#native-prisma-8-baseline-format)
retains one semantic receipt per graph edge and separate exact compiled-file receipts. Appending a candidate must preserve the baseline edge
prefix and snapshots. Reset replays the baseline graph into the owned local
PostgreSQL target before restoring sanitized records; migrate replays the entire
reviewed pending suffix. The SDK runs in a bounded owned child against a private
compiled copy and the proven loopback target. Credentials and provider output are
withheld, and failure preserves the existing recovery path. A subprocess and clean
environment do not constitute an operating-system sandbox against a malicious
local filesystem owner.

### Native Drizzle migrations

Core 2.2 advertising `rehearsalContracts.drizzleMigrations: 1` adds opt-in
PostgreSQL migrations in the pinned Drizzle format. Visual review requires Starter
0.1.27 or later with explicit format 4 support. Prisma's `nativeMigrations: 1`
and flat SQL histories keep their existing contracts.

```ts
postgresql: {
  migrationDirectory: "drizzle",
  migrationTool: {
    kind: "drizzle",
    kitVersion: "0.31.11",
    ormVersion: "0.45.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/drizzle-kit",
    ormPackageDirectory: "node_modules/drizzle-orm",
    driverPackageDirectory: "node_modules/pg",
  },
},
```

Select exact installed project-local packages yourself. Rehearsal neither installs
nor downloads the SDK, evaluates `drizzle.config.*`/schema files, generates
migrations, nor runs `push`. Only Kit `migrate` with Core-generated closed CJS
configuration targets an ownership-proven loopback PostgreSQL sandbox. The fixed
ledger is `drizzle.__drizzle_migrations`; other schemas, tables, drivers, providers,
Kit/ORM versions and release candidates are unsupported. Initially, Kit-resolvable
`postgres`, `@vercel/postgres` and `@neondatabase/serverless` are refused so a failed
`pg` import cannot silently select an alternate client. Kit's directly resolved
`esbuild` must be a stable 0.25.x release at patch 4 or later and joins the full
fingerprint; the isolated qualification fixture selects 0.25.12. This is not a
conformance claim for every patch. The pinned Kit lock can also contain unused
legacy esbuild 0.18.20 through `@esbuild-kit/core-utils`/`esm-loader`; the reviewed
migrate path uses embedded tsx and the direct patched esbuild transform API, not
those legacy loaders or esbuild's HTTP serve API. This narrow boundary does not
certify other SDK commands, Studio, application servers or a clean security audit.

Baseline creation uses explicit reviewed local records plus a native JSON ledger
export with exactly `id`, `hash` and `created_at`. For a first baseline from synthetic
data, [`baseline draft`](baselines.md#draft-the-first-baseline) writes both and the
policy's cutoff. The ledger can stop before the end of the journal, as it does when a
pull request adds entries: the baseline holds the entries the ledger records as applied,
and the later ones are candidates. The policy's native cutoff must be the ledger's last
entry, or creation is refused before record streaming or artifact creation. Review it
explicitly:

```json
{ "kind": "drizzle", "idx": 1, "when": 1720000001000, "tag": "a_index" }
```

Format 4 preserves the exact SQL bytes, journal order, entry fields and source ledger
IDs, and the exact raw `meta/_journal.json` when the ledger covers the whole journal.
When entries are pending, the baseline's journal is the committed journal cut to the
applied entries and written as drizzle-kit writes journals. A journal holds nothing else,
so the cut keeps every value the migrator reads. Source serial-ID gaps are valid
provenance; replay identity is the ordered SQL hash and native millisecond timestamp. SQL
filename lexical order and Prisma timestamp-file versions are not substituted.
Later candidate journals may append entries only while preserving the complete
baseline semantic prefix and SQL hashes. Journal formatting changes require fresh
candidate consent even when that prefix remains the same. Project files are never
changed and no history is regenerated. Generator-only snapshot metadata is bounded
and checked as regular files; it is not consumed by the selected migrate path.
History is limited to 10,000 entries, 8 MiB per file and 64 MiB total, including
journal and snapshot metadata sizes. The installed dependency closure is bounded
to 256 packages, 16,384 files and 384 MiB total; four readers share a 64 MiB
inflight buffer budget including growth sentinels.

The full resolved runtime dependency closure, including Kit's actual selected ORM
and `pg` packages, is fingerprinted before and after execution. Regular
project-local files are required. Links are followed only as described in
[package managers](#package-managers); other links and escaping or ambiguous
installations are refused. Fingerprinting detects observed identity/content/timestamp drift; it
is not a filesystem sandbox or an atomic snapshot against a malicious local owner.
The existing 120-second native execution/verification bound, cancellation, output
redaction and retained-volume recovery apply. A failed native migration preserves
the volume and blocks automatic resume until reviewed explicit reset. Hosted
source preparation, Storage, live impact measurement, statement-failure attribution, Client generation and
automatic history repair are outside this integration. Initial SDK qualification
targets PostgreSQL 17 on Ubuntu 24.04 x64 / Node 24; general Core platform checks do
not qualify other SDK/host combinations.

### Native Knex migrations

`rehearsalContracts.knexMigrations: 1` identifies the versioned Knex integration,
available in Core 2.10.0 and later. Select exact local
Knex 3.3.0 and its actually resolved pg 8.23.1 installation explicitly. MySQL and
MariaDB projects pin mysql2 instead; see
[Knex on MySQL and MariaDB](#knex-on-mysql-and-mariadb) for what differs there.

```ts
postgresql: {
  migrationDirectory: "database/migrations",
  migrationTool: {
    kind: "knex",
    version: "3.3.0",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/knex",
    driverPackageDirectory: "node_modules/pg",
  },
},
```

On PostgreSQL, only the default `public.knex_migrations` and its native lock are
supported. Keep migration modules as flat, confined ASCII `.cjs` filenames in native
filename order. Nested support files are part of the reviewed code bundle. Dotfiles,
`notes`, `node_modules`, package manifests, symlinks and escaping paths inside that
code root are refused. Inventory is limited to 10,000 migrations, 16,000 total
entries, depth 16, 8 MiB per file and 64 MiB total. The complete SDK dependency
closure uses the existing bounded native fingerprint; no persistent hash cache is
introduced. Discovery/review does not evaluate knexfile, project modules or `.env`.
There is no automatic install, dependency download, TypeScript/ESM loader, custom
migration source, custom ledger, provider, `down` or automatic unlock/repair support.

Knex's native ledger stores names, batches and times, **not historical file
checksums**. The explicit `historicalFileChecksums: "unavailable"` notice means a
baseline locks the currently reviewed migration/support bytes; it cannot prove
those were the bytes originally applied. The ledger can stop before the newest
migration files, as it does when a pull request adds migrations: the baseline keeps the
migrations it records as applied, with every support file, and the later ones are
candidates. The policy's `{kind:"knex",name:"FILE.cjs"}` cutoff must be the ledger's
last migration. Later candidates may append names only while preserving every baseline
migration and support-file receipt. No source history is rewritten. See
[baseline format 5](baselines.md#native-knex-format).

Execution uses genuine `knex.migrate.latest()` inside a disposable Linux worker,
not host JavaScript or a SQL translator. Only copied reviewed inputs and the full
resolved SDK are mounted read-only. For a linked install, the copy recreates each
followed link with its exact relative target, and must match the reviewed fingerprint. The fixed reviewed Node 24.21.0 image must
already exist locally; no image is pulled. Its pinned index is
`sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20`.
Docker's classic image store reports the image by its platform's config digest and
the containerd image store by that index; Rehearsal accepts either.
The initial execution path requires macOS, Linux or WSL with supported POSIX mount paths; native Windows host execution refuses before reset. A local selected Linux Docker daemon must report and enforce the required controls:
network `none`, nonroot UID 65532, read-only root/binds, private PID/IPC/cgroup
namespaces, dropped capabilities, no-new-privileges, built-in seccomp, no Docker
socket/host mounts or ports, no daemon logs, 256 MiB memory with no extra swap,
one CPU, 32 PIDs and bounded `/tmp` tmpfs. Qualification requires genuine SDK and
platform evidence for the exact release, image and enforced controls; metadata
alone is not that proof.

A bounded private Unix-socket relay reaches only the ownership-proven loopback
PostgreSQL target. Startup must name its exact database and dedicated restricted
role; worker-selected destinations, TLS/GSS/cancel negotiation and unknown startup
options are refused. The worker never receives the administrative password. The
role has no administrator membership, database CREATE, server-file/program,
replication or bypass-RLS privileges; only the supported application schema is
granted. Unsafe effective privileges, executable security-definer/untrusted
functions, foreign servers/wrappers or privileged extensions refuse execution.
Existing PUBLIC/application ACLs are never rewritten to make a target pass. Unknown
same-name roles are never adopted; a private cluster/database/role-OID receipt binds
reuse. Its temporary login credential is disabled and owned sessions are checked
at completion. These restrictions can make administrator-dependent migrations
unsupported; there is no privileged or host fallback.

Post-worker ledger reads, row restore and verification use separately authenticated
restricted PostgreSQL roles, not an administrative session followed by `SET ROLE`.
Only the restore role temporarily receives `SET` permission on
`session_replication_role` for cyclic-FK COPY restoration; catalog checks verify its
revocation and owned sessions are terminated afterward. This can suppress triggers
and FK enforcement inside the disposable database, so it is a specific restore
capability, not a claim that arbitrary SQL cannot change owned data. It does not
confer superuser, bypass-RLS, server-file or `ALTER SYSTEM` permission. Verification
is granted SELECT access without that capability. The generated application
connection uses a separate restricted DML role; its credential remains valid after
successful setup, while temporary worker/restore/verification logins are disabled. Core configuration
queries use a fifth ephemeral application-query role with application DML grants
but no CREATE or restore-parameter capability. Its sessions are terminated/checked
at phase exit even if SQL changes statement_timeout. Adapters receive the captured
user application environment while their Core SQL callback uses the temporary role;
that query credential is never written into the user environment. Existing live
application connections and the persistent password are preserved on query failure.
Each role has its own private project/cluster/database/OID receipt. The application
credential is additionally bound to the baseline generation and stored owner-private;
start and verify authenticate and reuse it without password rotation. Drift or failed
authentication refuses reuse while preserving an already live credential; replacement
requires reviewed reset or repair. Restricted COPY uses CONTINUE IDENTITY with
catalog-guarded setval for reviewed serial/identity columns, rather than granting
sequence ownership. Other migration producers retain their existing restart behavior. Runtime adapters
receive restricted credentials and cannot replace generated PostgreSQL connection
variables. Release qualification must exercise genuine SQL isolation, restore,
cancellation and recovery for the exact candidate; metadata and unit fixtures alone
do not establish those outcomes.

The fixed worker completion receipt describes worker cleanup only: `dataDeletionRequested:false` means no target-volume deletion was requested by cleanup. It does not promise that reviewed migration SQL leaves rows or tables unchanged.

The configured `proofCommand` remains an ordinary reviewed application command.
It receives the persistent application connection and must own its SQL query timeouts
and cancellation. Core supervises its process, but the native SQL deadline and ephemeral
session cleanup do not cover queries opened by that command. With a retained database,
a query can outlive its client; existing application sessions are not terminated as a
substitute for query cancellation. The configured stop/keep lifecycle still applies.

Native transactions and lock semantics remain Knex-owned. Core's native migration
execution and SQL verification phases each have a 120-second deadline. Cancellation tears down only the owned
worker and verifies its database sessions; unknown cleanup preserves recovery
receipts. A prior project worker blocks reset from deleting its mounted evidence.
A migration failure preserves the disposable volume and blocks automatic resume
until explicit reviewed reset. Container/kernel isolation assumes a trusted local
engine/kernel; it is not a hostile-host sandbox or a hard quota on PostgreSQL data
writes. Optional capacity admission includes an additional 256 MiB worker and one
container. JavaScript receives no static SQL Insights or statement-failure attribution.
Independent real SDK, database, cancellation and adversarial isolation acceptance
remain required before support is advertised.

#### Knex on MySQL and MariaDB

From Core 2.21.0, the `mysql` and `mariadb` blocks take the same
tool with the mysql2 driver, which serves both engines:

```ts
mysql: {
  migrationDirectory: "migrations",
  migrationTool: {
    kind: "knex",
    version: "3.3.0",
    driver: "mysql2",
    driverVersion: "3.25.0",
    packageDirectory: "node_modules/knex",
    driverPackageDirectory: "node_modules/mysql2",
  },
},
```

Exact Knex 3.3.0 and mysql2 3.25.0 are required, and `migrationTool` excludes
`migrationFormat`. Setup doesn't detect or draft this block yet. The migration
inventory rules, the worker image and its isolation controls, the unavailable
historical checksums and the `{kind:"knex",name:"FILE.cjs"}` cutoff are the ones
described above. These parts differ:

- **Knex's configuration is fixed.** The worker runs `knex.migrate.latest()` with the
  `mysql2` client, one pooled connection, the default `knex_migrations` and
  `knex_migrations_lock` tables and `.cjs` files only. No knexfile is read, so none of
  the project's connection options apply.
- **Transport.** The worker has no network. Its Knex connects to the worker's own
  loopback interface, and a bounded relay on the host carries that one session to the
  ownership-proven sandbox. The relay lets one handshake through, for the restricted
  account and its database only, and refuses TLS, compression, local file loading and
  multiple statements. The worker never receives the administrator's or the
  application's password.
- **One restricted account.** `rehearsal_knex_<hash>` runs migration code, reads Knex's
  ledger and loads the baseline's rows, one phase at a time. It holds every privilege on
  the sandbox's one database and nothing else. A private receipt in `runtimeWorkdir`
  binds it to the project, the engine, the database and the place it was created in,
  and an account without its receipt is never adopted. Each phase opens the account
  under a fresh password, then locks it, ends its sessions and checks the result. The
  application keeps its own account and password.
- **The administrator never reads or writes what migrations made.** Its connection
  selects no database and changes only the restricted account. A view, trigger or
  routine left by a migration therefore never runs with administrator rights, during
  the ledger read or the row restore.
- **Definers.** Views, triggers, routines and events a migration creates have the
  restricted account as their `DEFINER`, and they keep working for the application
  while the account is locked. Naming another account as `DEFINER` is refused by the
  server with error 1227.
- **Failures.** These engines commit DDL statement by statement, so a failed batch
  leaves its earlier statements and migrations applied. Rehearsal stops the container
  and keeps the volume and a failure receipt. `start`, `verify` and `migrate` refuse
  until `reset` recreates the sandbox; `run` resets first.
- **Deadlines.** The worker run, the verification phase, which reads the ledger, and
  the row restore phase have 120 seconds each. The 900 seconds a plain SQL restore gets
  don't apply, which bounds how many rows a Knex baseline can hold.
- **Baselines.** `baseline create --records --ledger` makes
  [format 10](baselines.md#mysql-baseline-format) from the rows of the source's
  `knex_migrations` table; `baseline draft` isn't available for these targets. See the
  [walkthrough](mysql.md#the-baseline-for-a-knex-project).

TypeScript or ES module migrations, a custom migration source or table name, `down`,
automatic unlock or repair, and SQL Insights for JavaScript aren't included, as on
PostgreSQL. Tested on MySQL 8.4 and MariaDB 11.8, with the pinned images, on macOS.

### Native TypeORM migrations

`rehearsalContracts.typeormMigrations: 1` identifies the versioned TypeORM integration,
which is new in Core 2.18.0. Select an exact local TypeORM
release, 1.1.4 or 0.3.31, and the pg 8.23.1 installation it actually resolves. MySQL
and MariaDB projects name mysql2 instead; see
[TypeORM on MySQL and MariaDB](#typeorm-on-mysql-and-mariadb) for what differs there.

```ts
postgresql: {
  migrationDirectory: "dist/migrations",
  migrationTool: {
    kind: "typeorm",
    version: "1.1.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/pg",
  },
},
```

TypeORM runs in the same isolated worker as Knex. Everything
[Native Knex migrations](#native-knex-migrations) says about the worker image and its
enforced controls, the private PostgreSQL relay, the restricted roles, the 120-second
deadlines, cancellation, recovery and capacity admission applies unchanged. The worker
shares Knex's container, role and receipt names, so cleanup and recovery work the same
way; its connection names itself `rehearsal-typeorm-worker`, and the relay refuses any
other name.

Rehearsal runs compiled JavaScript only. `migrationDirectory` names the folder your
build writes, such as `dist/migrations`; a `.ts` file there is refused with a message to
build first, and no TypeScript loader, type stripping or bundler is involved. Each
migration module is a top-level `.js`, `.cjs` or `.mjs` file named
`<13-digit timestamp>-<Name>`, exporting exactly one class whose name ends with the same
timestamp, as `typeorm migration:create` and `migration:generate` write them. Two
modules can't share a timestamp. Top-level source maps and declarations that `tsc`
writes beside a module (`.js.map`, `.d.ts` and their `.cjs`/`.mjs` forms) and support
files in subfolders are part of the reviewed code bundle. Dotfiles, `notes`,
`node_modules`, package manifests, symlinks, escaping paths and any other top-level file
are refused, with the same inventory limits as Knex.

Rehearsal builds its own data source in the worker. It never reads your data source
file, `ormconfig`, entities, subscribers or `.env` files: there are no entities,
`synchronize` and `dropSchema` are off, and the history table is TypeORM's default
`public.migrations`. A migration may import `typeorm` itself, `node:` built-ins and
files inside the migration folder. Any other import is refused before the database is
contacted, including entities and packages elsewhere in your project.

All waiting migrations run in one transaction, TypeORM's `transaction: "all"`, and a
failure rolls all of them back. A migration that sets its own `transaction` property is
refused. TypeORM identifies an applied migration by its class name, so a renamed class
whose timestamp is already recorded under another name is refused instead of running
again.

TypeORM's ledger stores timestamps and class names, **not historical file checksums**,
and reports `historicalFileChecksums: "unavailable"` as Knex does. Each ledger row's
timestamp must match the class name it records, and the rows must be the first
migrations in timestamp order. TypeORM itself would run a migration whose timestamp is
older than one already applied; Rehearsal refuses that order in the ledger and in later
candidates. The policy's `{kind:"typeorm",name:"FILE.js"}` cutoff must be the ledger's
last migration. See [baseline format 8](baselines.md#native-typeorm-format).

TypeORM 0.3.31 declares npm's `buffer` package, which shares a Node built-in's name.
Rehearsal copies it as part of the dependency closure, as Node would resolve `buffer/`.
Not included: `migration:revert`, custom history tables or schemas, other transaction
modes, the VS Code dashboard and the GitHub Action. Setup can draft these settings; see
[migration tool detection](#migration-tool-detection). Independent real
SDK, database, cancellation and adversarial isolation acceptance remain required before
support is advertised.

#### TypeORM on MySQL and MariaDB

From Core 2.21.0, the `mysql` and `mariadb` blocks take the same
tool with the mysql2 driver:

```ts
mysql: {
  migrationDirectory: "dist/migrations",
  migrationTool: {
    kind: "typeorm",
    version: "1.1.4",
    driver: "mysql2",
    driverVersion: "3.25.0",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/mysql2",
  },
},
```

Exact TypeORM 1.1.4 or 0.3.31 and mysql2 3.25.0 are required, and `migrationTool`
excludes `migrationFormat`. Setup doesn't detect or draft this block yet. The compiled
JavaScript rules, the allowed imports, the worker image and its isolation controls, the
single transaction mode, the unavailable historical checksums and the
`{kind:"typeorm",name:"FILE.js"}` cutoff are the ones described above. These parts
differ:

- **TypeORM's configuration is fixed.** The worker builds a data source of TypeORM's
  `mysql` type on MySQL and its `mariadb` type on MariaDB, with the mysql2 package, one
  pooled connection, no entities and the default `migrations` table. TypeORM 0.3.31 is
  told that mysql2 is its connector, because it would otherwise look for the older
  `mysql` package first. No data source file, `ormconfig` or `.env` is read, so none of
  the project's connection options apply.
- **Transport, account and definers.** They are the ones
  [Knex on MySQL and MariaDB](#knex-on-mysql-and-mariadb) describes. The worker's
  TypeORM connects to the worker's own loopback interface, and the relay lets through
  one handshake under the name `rehearsal-typeorm-worker`. Both tools use the one
  restricted account, `rehearsal_knex_<hash>`, and its receipt. That account runs
  migration code, reads the `migrations` ledger and loads the baseline's rows, so the
  administrator never reads or writes what migrations made.
- **Failures.** TypeORM's one transaction can't hold DDL on these engines: each
  statement commits as it runs, so a failed run leaves its earlier statements and
  migrations applied, unlike on PostgreSQL. Rehearsal stops the container and keeps the
  volume and a failure receipt. `start`, `verify` and `migrate` refuse until `reset`
  recreates the sandbox; `run` resets first.
- **Deadlines.** The worker run, the verification phase and the row restore phase have
  120 seconds each, as for Knex.
- **Baselines.** `baseline create --records --ledger` makes
  [format 11](baselines.md#mysql-baseline-format) from the rows of the source's
  `migrations` table; `baseline draft` isn't available for these targets. See the
  [walkthrough](mysql.md#the-baseline-for-a-typeorm-project).

`migration:revert`, a custom history table, other transaction modes, entity
`synchronize` and SQL Insights for JavaScript aren't included, as on PostgreSQL. Tested
on MySQL 8.4 and MariaDB 11.8 with both TypeORM releases, with the pinned images, on
macOS with npm installs.

### dbmate migrations

`postgresql.migrationFormat` names SQL files written for a migration tool that
Rehearsal applies itself. Unlike `migrationTool`, no package or binary is pinned or run,
so the two settings can't be combined. The formats are dbmate,
[golang-migrate](#golang-migrate-migrations) and [Flyway](#flyway-migrations):

```js
postgresql: {
  migrationDirectory: "db/migrations",
  migrationFormat: { kind: "dbmate" },
},
```

Rehearsal reads each file the way dbmate 2.39.0 does and refuses one that dbmate would
refuse to parse, before any database work. A file holds one or more sections, each a
`-- migrate:up` block followed by a `-- migrate:down` block, with only comments and blank
lines before the first. File names stay `YYYYMMDDHHMMSS_name.sql`, the `dbmate new`
format, and the 14-digit timestamp is the version.

Only up blocks run. Each runs between `BEGIN` and `COMMIT` unless its directive says
`transaction:false`; then PostgreSQL receives the block as one query, as dbmate sends it.
After a file's last block, Rehearsal inserts its version into `schema_migrations` in the
current schema, inside that block's transaction when it has one. The table is created at
reset as `schema_migrations (version varchar primary key)`, as dbmate creates it, next to
Rehearsal's own `rehearsal_internal.schema_migrations` ledger, and `verify` checks that
the two list the same versions. `baseline draft` runs the up blocks without creating
dbmate's table.

The baseline ledger is Rehearsal's ordinary
[migration ledger](baselines.md#draft-the-first-baseline), not dbmate's table. Leave
`schema_migrations` out of the sanitization policy. Static Insights and impact review
read only the up blocks, with each line at its place in the file.

Not supported yet: other version formats, `--migrations-table` or a
schema-qualified table and `schema.sql`. See the
[dbmate walkthrough](dbmate.md).

#### dbmate with SQLite

From Core 2.17.0, a SQLite project sets the same field in its
`sqlite` block. SQLite reads dbmate and [Flyway](#flyway-with-sqlite) files:

```js
sqlite: {
  sourceDatabase: "db/development.sqlite3",
  migrationDirectory: "db/migrations",
  migrationFormat: { kind: "dbmate" },
},
```

Files are read and refused as above, and only up blocks run. The whole candidate still
runs in the SQLite sandbox's single transaction, as plain SQLite migrations do, so a
`transaction:false` block runs inside it, and PRAGMAs and transaction statements stay
refused. After each file, Rehearsal inserts its version into `schema_migrations`,
created when missing as `"schema_migrations" (version varchar(128) primary key)`, the
table dbmate's SQLite driver creates.

A SQLite baseline is a copy of a database file, so dbmate's table is part of the
records: list it in the privacy policy with `version` set to `KEEP`. `baseline create`
refuses with `SQLITE_TOOL_HISTORY_MISMATCH` (exit code 4) when its rows don't list exactly
the migrations in the ledger, because dbmate would then treat a different set as
applied. `baseline draft` records a version for each migration it applies, and its
drafted policy keeps them. `verify` checks the table again and refuses a sandbox whose
rows changed with the same code (exit code 7); `reset` restores it.

### golang-migrate migrations

```js
postgresql: {
  migrationDirectory: "db/migrations",
  migrationFormat: { kind: "golang-migrate" },
},
```

Rehearsal reads the folder the way golang-migrate 4.20.1 does. Each version has a
`YYYYMMDDHHMMSS_name.up.sql` file, the `migrate create -ext sql` format, and an optional
`YYYYMMDDHHMMSS_name.down.sql`. Only up files run, and down files are never read for SQL.
Before any database work, Rehearsal refuses:

- a `.sql` file golang-migrate would skip;
- an up file whose extension isn't exactly `.sql`;
- two files with the same version and direction;
- a down file without its up file.

PostgreSQL receives each up file as one query, as golang-migrate's PostgreSQL driver
sends it, so its statements succeed or fail together. Around each file, Rehearsal keeps
golang-migrate's one row in `schema_migrations` in the current schema: it marks the
version dirty before the file and clean after it, each in its own transaction. A failed
file leaves the version dirty, as golang-migrate does.

The table is created at reset as
`schema_migrations (version bigint not null primary key, dirty boolean not null)`, next to
Rehearsal's own ledger. `verify` checks that the row names the last migration Rehearsal
applied and is clean. `baseline draft` runs the up files without creating the table.

A failure names the file's line when PostgreSQL reports an error position, counted
within the file. Rehearsal reads verbose `psql` errors for that number only; the SQL stays
withheld. A baseline records the format and keeps the up files under their own names,
which may use only letters, digits, underscores and hyphens. Leave `schema_migrations` out
of the sanitization policy.

Not supported yet: sequential (`-seq`) or `unix` versions,
`x-migrations-table` and `x-multi-statement`. See the
[golang-migrate walkthrough](golang-migrate.md).

golang-migrate is for PostgreSQL only. Its official image has no SQLite driver, so the
real tool could never check the rows Rehearsal writes; a `sqlite` block with
`{ kind: "golang-migrate" }` is refused with that reason.

### Flyway migrations

```js
postgresql: {
  migrationDirectory: "db/migration",
  migrationFormat: { kind: "flyway" },
},
```

Rehearsal reads the folder the way Flyway 13.15.0 does with its default settings and
runs versioned SQL migrations named `VYYYYMMDDHHMMSS__description.sql`. Before any
database work, it refuses:

- repeatable (`R__`), undo (`U`) and baseline (`B`) migrations, callbacks such as
  `afterMigrate.sql`, script migrations and `.sql.conf` script settings;
- a `.sql` file Flyway would skip, two migrations with one version and a subfolder, whose
  migrations Flyway would also read;
- a migration with a `${...}` placeholder or a `COPY ... FROM STDIN`;
- a migration that mixes statements that must run outside a transaction with ones that
  run inside one, which Flyway refuses while `mixed` is off.

Each migration is split into statements where Flyway's PostgreSQL parser splits it, and
PostgreSQL receives each statement as its own query. A migration runs inside one
transaction unless a statement can't, such as `create index concurrently`, `vacuum`,
`reindex schema` or `create database`; then each statement commits on its own, as under
Flyway.

With Flyway's default `postgresql.transactional.lock=true`, Flyway holds its lock in a
second transaction that stays open while it runs a migration outside one, and some
statements wait for that transaction forever: `create index concurrently`, `reindex` of a
schema, database or system, and `vacuum full` of every table, of `flyway_schema_history`
or of the catalogs Flyway reads. Before any SQL runs, Rehearsal refuses a candidate
migration with one of them. Migrations the baseline includes aren't checked, because
Flyway never runs them again. When the project sets
`flyway.postgresql.transactional.lock=false`, as Flyway advises for these statements, set
the same in Rehearsal:

```js
migrationFormat: { kind: "flyway", transactionalLock: false },
```

`transactionalLock` is `true` or `false` and applies to Flyway only.

After a migration's statements, Rehearsal adds Flyway's row to `flyway_schema_history` in
the current schema: the next rank, the version, the description with underscores as
spaces, type `SQL`, the file name, Flyway's CRC-32 checksum, the database user it started
as, the elapsed milliseconds and `success` true. The row is part of the migration's
transaction when it has one. A failed migration writes no row; Flyway would record a
failed row for one outside a transaction, but a rehearsal starts again from its baseline.

The table is created at reset with Flyway's columns, primary key and index, next to
Rehearsal's own ledger. `verify` checks each row's version, file name, checksum and
success against the migrations Rehearsal applied. `baseline draft` runs the migrations
without creating the table. A failure names the file and the line PostgreSQL reports,
or the first line of the failed statement. A baseline records the format and keeps the
migrations under their own names, which may use only letters, digits, underscores and
hyphens. Leave `flyway_schema_history` out of the sanitization policy.

Not supported yet: other version styles, the migration types and files
above, placeholders, a custom `table`, `schemas` or `defaultSchema`, and settings such
as `mixed`, `group`, `outOfOrder` and `executeInTransaction`. See the
[Flyway walkthrough](flyway.md).

#### Flyway with SQLite

From Core 2.17.0, a SQLite project sets the same field in its
`sqlite` block:

```js
sqlite: {
  sourceDatabase: "db/app.sqlite",
  migrationDirectory: "db/migration",
  migrationFormat: { kind: "flyway" },
},
```

Files are named and refused as above, and a placeholder is refused too. A description may
use only letters, digits, underscores and hyphens, because the baseline keeps the
migrations under their own names. `transactionalLock` is a PostgreSQL setting and is
refused here. SQLite splits each file into statements itself, and the whole candidate
runs in the SQLite sandbox's single transaction, as plain SQLite migrations do, so
PRAGMAs and transaction statements stay refused.

After each file, Rehearsal adds Flyway's row to `flyway_schema_history`: the next rank,
the version, the description with underscores as spaces, type `SQL`, the file name,
Flyway's CRC-32 checksum, an empty `installed_by` (Flyway's SQLite connection has no
user), the elapsed milliseconds and `success` 1. When the file has no table, Rehearsal
creates it and its `flyway_schema_history_s_idx` index with the text Flyway 13.15.0 uses
on SQLite.

A SQLite baseline is a copy of a database file, so Flyway's table is part of the records:
keep every column in the privacy policy with the action `KEEP`. `baseline create` refuses
with `SQLITE_TOOL_HISTORY_MISMATCH` (exit code 4) unless the rows match the ledger: the
same versions and file names in order, each successful, with the checksum of the file as
it is now. Otherwise Flyway would treat a different set as applied, or `flyway validate`
would refuse a changed file. `baseline draft` writes a row for each migration it applies,
and its drafted policy keeps them. `verify` checks the rows again and refuses a sandbox
whose rows changed with the same code (exit code 7); `reset` restores it.

### Cloudflare D1 migrations

A Cloudflare D1 project rehearses its migrations against its local D1 database, the
SQLite file `wrangler d1 migrations apply --local` and `wrangler dev` keep under
`.wrangler/state/v3/d1/miniflare-D1DatabaseObject/`. Rehearsal reads the folder as
wrangler 4.177.0 does with its default settings, applies each file itself and writes
wrangler's own `d1_migrations` rows, so `wrangler d1 migrations list --local` treats the
result as its own. It never runs wrangler and never contacts Cloudflare, so your remote
D1 database is never read or changed. D1 is a SQLite format:

```js
runtime: { target: "sqlite" },
sqlite: {
  sourceDatabase:
    ".wrangler/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite",
  migrationDirectory: "migrations",
  migrationFormat: { kind: "d1" },
},
```

Set `migrationDirectory` to your binding's `migrations_dir`, `migrations` by default.
Each `.sql` file at the top of the folder is a migration, named the way
`wrangler d1 migrations create` names it: a number, an underscore, a name of letters,
digits, underscores and hyphens, and `.sql`, such as `0001_create_books.sql`. Files run
in the order of their numbers. Subfolders are skipped, as wrangler's default
`migrations_pattern` skips them. Rehearsal refuses with `D1_MIGRATION_UNREADABLE` a
`.sql` file without a leading number, which wrangler would apply after every numbered
file; two files with the same number; numbers written with different widths, such as
`12_` beside `0001_`; and a number longer than 14 digits. Rehearsal's history keeps
14-digit versions, so `0001_create_books.sql` is version `00000000000001` there; the
file name is what D1's table records. `migrations_pattern` and `migrations_table` aren't
read: a binding that sets either isn't supported yet. `migrationFormat` is refused in
`config.postgresql` with kind `"d1"`.

Wrangler applies each file together with its history row in one atomic batch. Rehearsal
runs the whole candidate in the SQLite sandbox's single transaction instead, as for
plain SQLite migrations, and SQLite splits each file into statements itself. PRAGMAs,
including `PRAGMA defer_foreign_keys`, and transaction statements stay refused. Foreign
keys are enforced on every statement, as D1 enforces them.

After each file, Rehearsal inserts its name into `d1_migrations`, and SQLite fills in the
next `id` and `applied_at` in UTC, as on a wrangler-built file. When the file has no
table, Rehearsal creates it with wrangler's own text. The baseline is a copy of the
database file, so `d1_migrations` comes with it: keep its `id`, `name` and `applied_at`
columns in the privacy policy with the action `KEEP`. `baseline create` refuses with
`SQLITE_TOOL_HISTORY_MISMATCH` (exit code 4) unless the names match the ledger in order,
and `verify` refuses a sandbox whose rows changed with the same code (exit code 7);
`reset` restores it. `baseline draft` writes a row for each migration it applies, and
its drafted policy keeps them. See the [D1 walkthrough](d1.md).

### Drizzle with SQLite

From Core 2.19.0, a SQLite project can rehearse the migrations Drizzle
Kit generates. Rehearsal reads the folder as drizzle-orm 0.45.4's migrator reads it,
applies each migration itself and writes Drizzle's own `__drizzle_migrations` rows. It
never runs Drizzle Kit or drizzle-orm, so no Drizzle package needs to be installed:

```js
runtime: { target: "sqlite" },
sqlite: {
  sourceDatabase: "data/app.db",
  migrationDirectory: "drizzle",
  migrationFormat: { kind: "drizzle" },
},
```

Set `migrationDirectory` to the folder `out` names in `drizzle.config.*`, `drizzle` by
default. `meta/_journal.json` lists the migrations in order. The journal must name the
`sqlite` or `turso` dialect and list between 1 and 1,000 entries, and it may be at most
1 MiB. Each entry's tag names a file, `<tag>.sql`, at the top of the folder, and
the tag may hold only letters, digits, underscores and hyphens. Rehearsal refuses with
`DRIZZLE_MIGRATION_UNREADABLE` a journal that is missing or unreadable, an entry whose
file is missing, a tag listed twice, a `when` that isn't a whole number of milliseconds
or is no later than the entry before it, and a top-level `.sql` file the journal doesn't
list.
drizzle-orm decides what to apply by comparing each entry's `when` with the newest
`created_at` it recorded, so it would skip an entry that isn't later, or never apply an
unlisted file. Rehearsal's history keeps 14-digit versions, so an entry's `when` is
padded to 14 digits there. `meta/` snapshots aren't read.

Rehearsal splits each file at every `--> statement-breakpoint`, as drizzle-orm does, and
runs each section as one statement. A section with more than one statement, or none, is
refused with reason `section-statements`, naming its line: drizzle-orm's libsql driver
runs only such a section's first statement and records the migration anyway. Every
waiting migration runs in the SQLite sandbox's single transaction, as drizzle-orm runs
them in one.

Foreign keys follow the driver that applies your migrations. Without `driver`, or with
`driver: "libsql"`, they follow drizzle-orm's libsql migrator, which
`drizzle-kit migrate` uses whenever `@libsql/client` is installed: they are off while
the migrations run, so a table rebuild can drop and recreate a table other rows refer
to. drizzle-kit wraps such a rebuild in `PRAGMA foreign_keys=OFF;` and
`PRAGMA foreign_keys=ON;` sections, which SQLite ignores inside the transaction;
Rehearsal accepts exactly those two and runs nothing for them. Every other PRAGMA, and
transaction statements, stay refused. Unlike the libsql migrator, Rehearsal runs
`PRAGMA foreign_key_check` once each file has run and refuses with reason
`foreign-key-check` when a row refers to a row that doesn't exist, naming the file;
libsql would record that migration and leave the broken reference behind.

From Core 2.21.0, `driver: "better-sqlite3"` follows drizzle-orm's
better-sqlite3 migrator instead, which `drizzle-kit migrate` uses when `@libsql/client`
isn't installed:

```js
migrationFormat: { kind: "drizzle", driver: "better-sqlite3" },
```

better-sqlite3 opens a database with foreign keys on and the migrator leaves them on,
so SQLite enforces them while the migrations run. The two `PRAGMA foreign_keys` sections
still do nothing, and Rehearsal adds no check of its own, because the driver runs none.
What a rebuild of a table other rows refer to does then depends on the foreign key:

- With `ON DELETE no action` or `restrict`, SQLite refuses the `DROP TABLE`. The refusal
  has reason `foreign-key-enforced` and names the statement and its line. `set default`
  ends the same way unless the default is null, and so does any other statement that
  leaves a row referring to a missing one, where it runs.
- With `ON DELETE cascade`, the `DROP TABLE` deletes the rows that refer to the table.
  With `ON DELETE set null`, it clears their keys. The migration is applied and recorded,
  as it would be on your database, so have your proof command check the rows it needs.
- With a `DEFERRABLE INITIALLY DEFERRED` key, SQLite refuses to commit the run, even
  though a table of the same name is back in place by then. It doesn't say which
  statement it counted, so the refusal, with reason `foreign-key-commit`, names the last
  file of the run.

If your code turns foreign keys off around `migrate()`, leave `driver` out: that is what
the default models. Changing `driver` needs no new baseline, because Drizzle's history
rows are the same with both drivers; the next `run` rebuilds the sandbox. Any other
`driver` is refused, and so is `driver` with another format `kind`. Drizzle's other
SQLite drivers, such as Bun, Expo and Durable Objects, aren't modeled.

After each migration, Rehearsal inserts the SHA-256 of the file's text as `hash` and the
entry's `when` as `created_at` into `__drizzle_migrations`, and leaves `id` empty, as
drizzle-orm's SQLite migrator does. When the file has no table, Rehearsal creates it
with drizzle-orm's own text. The baseline is a copy of the database file, so the table
comes with it: keep its `id`, `hash` and `created_at` columns in the privacy policy with
the action `KEEP`. `baseline create` refuses with `SQLITE_TOOL_HISTORY_MISMATCH` (exit
code 4) unless the rows match the ledger's files and journal entries in order, so a file
edited after it was applied is caught, and `verify` refuses a sandbox whose rows changed
with the same code (exit code 7); `reset` restores it. `baseline draft` writes a row for
each migration it applies, and its drafted policy keeps them.

A local libSQL or Turso file is a SQLite file and works the same way. A remote
`libsql://`, `https://` or `wss://` database is never read. On PostgreSQL, Rehearsal runs
Drizzle Kit itself through [`migrationTool`](#native-drizzle-migrations), and
`migrationFormat` is refused in `config.postgresql` with kind `"drizzle"`. See
[SQLite projects](drizzle.md#sqlite-projects) in the Drizzle walkthrough.

### Prisma Migrate with SQLite

From Core 2.19.0, a SQLite project can rehearse the migrations
`prisma migrate dev` creates. Rehearsal reads the folder as Prisma 7.10.1's
`migrate deploy` reads it, applies each migration itself and writes Prisma's own
`_prisma_migrations` rows. It never runs Prisma or its schema engine, so no Prisma
package needs to be installed:

```js
runtime: { target: "sqlite" },
sqlite: {
  sourceDatabase: "data/app.db",
  migrationDirectory: "prisma/migrations",
  migrationFormat: { kind: "prisma" },
},
```

Each subfolder of `migrationDirectory` is one migration, applied in the order of the
folder names, with its SQL in `migration.sql`; files beside the folders are not read.
Rehearsal names each migration after its folder with `.sql` added, such as
`20261226234914_init.sql`, in its ledger and history. A folder name must be a number of
at most 14 digits, an underscore and a name of letters, digits, underscores and hyphens,
as `prisma migrate dev` writes it. Rehearsal's history keeps 14-digit versions, so the
number is padded to 14 digits there, and the padded numbers must increase in name order.
`migration_lock.toml`, when present, must name the `sqlite` provider. Rehearsal refuses
with `PRISMA_MIGRATION_UNREADABLE` a lock file that names another provider or none, a
folder whose name doesn't follow these rules, a number that doesn't increase, and a
folder without `migration.sql`, which Prisma refuses too.

Rehearsal runs each `migration.sql` statement by statement. Prisma runs it without a
transaction, so a failure there leaves the statements before it applied and a failed row
that `prisma migrate resolve` must clear. Rehearsal runs every waiting migration in the
SQLite sandbox's single transaction instead, so a refusal leaves the sandbox unchanged.

Foreign keys follow the table rebuilds Prisma writes. To change a column SQLite can't
alter in place, Prisma rebuilds the table between `PRAGMA defer_foreign_keys=ON;`
`PRAGMA foreign_keys=OFF;` and `PRAGMA foreign_keys=ON;` `PRAGMA defer_foreign_keys=OFF;`,
so dropping the old table neither deletes nor changes the rows that refer to it, whatever
their `ON DELETE` action. Foreign keys can't be turned off inside a transaction, so
Rehearsal keeps them off while the migrations run and accepts exactly these four PRAGMAs,
as statements of their own, without running them. Every other PRAGMA, and transaction
statements, stay refused. Once each file has run, Rehearsal runs
`PRAGMA foreign_key_check` and refuses with reason `foreign-key-check` when a row refers
to a row that doesn't exist, naming the file. Outside a rebuild, Prisma keeps foreign
keys on, so a statement there that leaves such a row fails with Prisma too. A file that
relies on an `ON DELETE` or `ON UPDATE` action outside a rebuild, such as deleting rows
whose children cascade, is refused here, because no action runs while foreign keys are
off.

After each migration, Rehearsal inserts a finished row into `_prisma_migrations`, as
Prisma's schema engine does: a random `id`, the SHA-256 of `migration.sql` as
`checksum`, the folder name as `migration_name`, `started_at` and `finished_at` in Unix
milliseconds, and `applied_steps_count` 1. When the file has no table, Rehearsal creates
it with Prisma's own text. The baseline is a copy of the database file, so the table
comes with it: keep its `id`, `checksum`, `finished_at`, `migration_name`, `logs`,
`rolled_back_at`, `started_at` and `applied_steps_count` columns in the privacy policy
with the action `KEEP`. `baseline create` refuses with `SQLITE_TOOL_HISTORY_MISMATCH`
(exit code 4) unless the rows match the ledger's folders and their current files in order:
a row for an edited file, a renamed folder or a failed migration that was never resolved
is refused, and a row `prisma migrate resolve --rolled-back` marked is left out, as
Prisma leaves it out. `verify` refuses a sandbox whose rows changed with the same code
(exit code 7); `reset` restores it. `baseline draft` writes a row for each migration it
applies, and its drafted policy keeps them.

On PostgreSQL, Rehearsal runs Prisma itself through
[`migrationTool`](#native-prisma-migrations), and `migrationFormat` is refused in
`config.postgresql` with kind `"prisma"`. See
[SQLite projects](prisma-7.md#sqlite-projects) in the Prisma 7 walkthrough.

## Application proof and hands-on sessions

Application `startCommand`, `proofCommand` and dependent `prepareCommand` values are
split into an executable and arguments without a shell. Single and double quotes group
text, adjacent quoted and unquoted fragments form one argument, and `""` or `''` preserves
an empty argument. The executable must contain non-whitespace text. Backslashes remain
literal rather than escaping quotes or spaces; shell expansion, pipes and redirection
are not performed. Unmatched quotes refuse launch.

`startCommand` is the ordinary application command. When `readiness` is present,
`rehearsal run` launches it with a minimal environment, waits for the exact local status,
runs proofs, and stops only that child process group. `environmentVariables` explicitly
maps generated runtime values such as `primary:DATABASE_URL`; undeclared inherited
hosted secrets are not passed through.

Before spawning the application, Rehearsal checks the readiness endpoint's local
TCP port. An existing listener or unknown availability refuses startup; Rehearsal
does not reuse, replace or stop that application. Choose another port or stop your
existing app explicitly. Update both the project-owned start command and the
Rehearsal URLs together. This bounded startup check sends no HTTP request or URL
query values and is not a permanent port reservation; another process can still
race startup, so readiness and child-exit checks remain necessary.

Your application framework may still load `.env` files from the project directory on
its own. Rehearsal cannot intercept that file loading. If a local proof could otherwise
pick up a hosted URL, token, CAPTCHA key, or similar value, set an explicit safe local
value in the configured `startCommand` or the framework's test-mode configuration.
Environment filtering is a process boundary, not an operating-system or file-access
firewall.

Supabase targets write validated loopback-only `DATABASE_URL`, `PGHOST`, `PGPORT`,
`PGDATABASE`, `PGUSER`, and `PGPASSWORD` values into the ignored runtime environment.
Package-owned identity commands use that same local connection; an adapter is not
required to provide it.

`proofOutput` controls what a failed proof shows. The default, `"private"`, saves the
masked end of its output in `.rehearsal/results/` and names the file. `"print-tail"`
also prints the last lines of stderr and stdout in the terminal. Set it only when the
proof prints nothing sensitive; masking covers connection strings, JWTs, bearer tokens
and Supabase keys, not other values. See [Run results](commands.md#run-results).

`proofCommand` remains an ordinary project test command. Optional `httpProofs` add
package-owned checks and must include real positive and negative expectations. A 200,
404, 401, empty result, or non-5xx response is not a positive unless it matches the
declared status and body assertion.

After a successful rehearsal, `rehearsal open` uses the same `startCommand`, readiness
check, and environment mappings for a hands-on session. It starts and verifies every
configured database target but does not reset them. The app remains available until
`Ctrl+C` or `Ctrl+Z`; Rehearsal stops its application process group and, by default,
the database targets. Database and Storage changes are retained. Use `open` or `start`
to restart the retained environment before verification. Explicit lifecycle settings
can keep the targets running.

`application.readiness` is required for `open`. Point it at a route that returns the
configured status only when the local app is ready. Keep the URL on a loopback host.

## Runtime adapters

Existing adapters remain compatible, but new projects should first use `runtimePolicy`,
`identityPolicy`, environment mappings, and HTTP proofs. Use an adapter only for a shape
the documented declarations explicitly reject. See [adapters](adapters.md).

## Advanced library entry points

The CLI is the primary interface. Baseline builders and project-owned refresh tooling
may use these explicit subpaths:

- `@rehearsal-db/core/baseline`
- `@rehearsal-db/core/migrations`
- `@rehearsal-db/core/schema`
- `@rehearsal-db/core/diagnostics`
- `@rehearsal-db/core/process-environment`
- `@rehearsal-db/core/privacy`
- `@rehearsal-db/core/service-environment`
- `@rehearsal-db/core/source-access`

These advanced entry points ship as ordinary ESM JavaScript with generated TypeScript
declarations. The root configuration and sanitization contract remains the explicitly
reviewed public type surface. The exact current boundary is documented in
[TypeScript](typescript.md).

Undocumented files under `scripts/` are package internals and are not compatibility
contracts.
