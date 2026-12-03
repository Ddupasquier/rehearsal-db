<p align="center">
  <img src="https://raw.githubusercontent.com/Ddupasquier/rehearsal-db/main/docs/site/logo-mark.svg" width="104" height="104" alt="Rehearsal logo" />
</p>

<h1 align="center">Rehearsal</h1>

<p align="center"><strong>Your migration passed on an empty database. Production will not be empty.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rehearsal-db/core"><img alt="npm version" src="https://img.shields.io/npm/v/%40rehearsal-db%2Fcore?style=flat-square&logo=npm&logoColor=white&labelColor=1c2a34&color=287b5c" /></a>
  <a href="https://www.npmjs.com/package/@rehearsal-db/core"><img alt="Monthly npm downloads" src="https://img.shields.io/npm/dm/%40rehearsal-db%2Fcore?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=1c2a34&color=287b5c" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/npm/l/%40rehearsal-db%2Fcore?style=flat-square&labelColor=1c2a34&color=287b5c" /></a>
  <a href="https://ddupasquier.github.io/rehearsal-db/"><img alt="Read the documentation" src="https://img.shields.io/badge/docs-read_the_guide-269fab?style=flat-square&labelColor=1c2a34" /></a>
</p>

<p align="center">
  <a href="https://ddupasquier.github.io/rehearsal-db/capabilities/">Shipped features</a> ·
  <a href="https://ddupasquier.github.io/rehearsal-db/roadmap/">Roadmap</a> ·
  <a href="https://ddupasquier.github.io/rehearsal-db/">Read the documentation</a> ·
  <a href="https://www.npmjs.com/package/@rehearsal-db/core">View on npm</a> ·
  <a href="https://ddupasquier.github.io/rehearsal-db/vscode/">Free VS Code Starter</a> ·
  <a href="https://github.com/Ddupasquier/rehearsal-db">Source on GitHub</a> ·
  <a href="https://github.com/Ddupasquier/rehearsal-db/issues">Report a problem</a>
</p>

Most migration tests start with an empty database. Production does not.

Existing rows, relationships, authentication identities, stored files, and migration
history are where risky changes break. A migration can build successfully and still fail
against the data and application behavior you actually have.

**Rehearsal catches those problems before deployment.** It restores a reviewed,
sanitized baseline into a disposable PostgreSQL, Supabase or SQLite sandbox, applies
only the exact migrations you approve, and runs your application's own proof.

## Ready to use today

| Your goal                             | Included in the free CLI                                                                                     | Explore                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| **Start with a useful copy**          | Verified baselines, privacy transformations and representative datasets that preserve relationships          | [Baselines](docs/baselines.md)                                                     |
| **Use your migration workflow**       | SQL history, Prisma Migrate 7.10.1, Prisma 8 RC compiled PostgreSQL graphs, and Drizzle                      | [Supported toolchains](docs/capabilities.md#supported-environments-and-toolchains) |
| **Prove the application still works** | Full rehearsals, migration without reset, project-owned tests, HTTP checks and hands-on application sessions | [Hands-on tutorial](docs/tutorial.md)                                              |
| **Exercise the whole local stack**    | PostgreSQL or Supabase, declared dependent databases, approved Storage files and local authentication        | [Configuration](docs/configuration.md)                                             |
| **Understand the change**             | Static migration warnings, read-only impact measurements and baseline or execution-plan inspection           | [CLI reference](docs/commands.md)                                                  |
| **Control memory and disk use**       | Resource inventory, reviewed cleanup, lifecycle policies and qualified Colima VM controls                    | [Runtime lifecycle](docs/runtime-lifecycle.md)                                     |
| **Recover with useful evidence**      | Cancellation, retained failure state, Doctor and redacted support reports                                    | [Troubleshooting](docs/troubleshooting.md)                                         |
| **Work visually**                     | A free VS Code dashboard for review, execution, configuration, resources and reports                         | [VS Code Starter](docs/vscode.md)                                                  |

**[See the complete shipped-capability catalog →](docs/capabilities.md)** ·
[See queued, planned and paused work](docs/roadmap.md)

SQLite requires **Core 2.3.0**, with **Starter 0.1.29** for its editor workflow.
Confirm each version in the channel you use before installing; the
[capability catalog](docs/capabilities.md) owns verified published availability.
See [SQLite rehearsals](docs/sqlite.md) for the file-backed scope and sampled
process-memory supervision, which is not a hard memory quota.

The [runtime lifecycle guide](docs/runtime-lifecycle.md) explains interruption and
recovery limits, including what to review before repeating a failed run.

Projects with a separate publication or read-model database can declare it as a
dependent target. Rehearsal then manages the complete isolated runtime stack.

Normal rehearsal commands never connect to a hosted database. An optional, separately
approved preparation workflow can create a short-lived read-only export surface, stream
it through a reviewed privacy policy, and retire the access again. It is never part of
`run`, `reset`, `migrate`, or application launch. Rehearsal is not a backup system or a
production deployment tool.

The CLI is free and MIT-licensed, with stable releases on
[npm](https://www.npmjs.com/package/@rehearsal-db/core). The
[capability catalog](docs/capabilities.md) records verified published versions and
their support limits. Prefer a visual workflow?
[Install the free VS Code Starter preview](docs/vscode.md). Its included features are
free indefinitely for personal or commercial development—no account, card, or trial.

Work on a branch and keep a working backup of your project. Rehearsal's local safety
boundaries do not replace version control or backups.
Prisma Migrate **7.10.1** remains supported. Core **2.4.0** adds **Prisma 8 RC**
compiled PostgreSQL migration graphs alongside it; see the
[Prisma 8 profile](docs/configuration.md#native-prisma-8-migrations) for exact SDK
versions, setup and supported limits. Each integration is selected explicitly.

## What you need

The quick start below uses PostgreSQL or Supabase. SQLite has separate
[native runtime requirements](docs/sqlite.md#requirements) and needs no Docker or VM.

- Node.js 22, 24, or 26 and npm (Node.js 24 LTS recommended)
- Docker Desktop, Colima, or another Docker-compatible engine
- SQL migration files or a [supported Prisma or Drizzle project](docs/capabilities.md#supported-environments-and-toolchains)
- a project test command that can prove the migrated application works
- Supabase CLI 2.117.0 for a Supabase project, or the local
  `postgres:17-alpine` image for a PostgreSQL project

No database experience is required to follow the guide, but you should understand what
your migration is intended to change.

## Quick start

Prefer OS-specific files? Use the [Windows / WSL 2](installers/windows/README.md),
[macOS](installers/macos/README.md) or [Linux](installers/linux/README.md) setup folder.
These readable helpers accept existing Node.js 22, 24 or 26 and check prerequisites by
default; installation is an explicit option. They do not install OS tools or start a
database. See [their exact behavior and release availability](installers/README.md).

From your project directory:

```bash
npm install --save-dev @rehearsal-db/core
npx rehearsal
```

For an ordinary npm application install, Rehearsal safely creates a commented
`rehearsal.config.mjs` in the project root, adds only its local-artifact entries to
`.gitignore`, and prepares the isolated local runtime configuration. It detects the
project name, database target, migration paths, commands, and free ports. Review lines
marked `CHECK`, then open the guide. Existing files are never overwritten. If a supported
root or nested config already exists, Rehearsal reports that active path and does not
create a competing file; see [Configuration](docs/configuration.md#workspaces-and-custom-paths).

If install scripts are disabled or the workspace root is ambiguous, installation makes
no guess. Run `npx rehearsal` inside the application and choose **Set the stage** for the
same previewed setup.

For PostgreSQL, download the reviewed local image once before running the guide:

```bash
docker pull postgres:17-alpine
```

Rehearsal itself never downloads a database image during a rehearsal.

For local Google or GitHub sign-in, the generated config includes a commented
`supabase.authentication` example. It names an ignored owner-only credential file;
Rehearsal generates the provider block and local callback inside the disposable runtime.
See [Supabase authentication](docs/configuration.md#supabase-authentication).

## Three terms you will see

- **Baseline:** a locked, safe starting copy of your schema and test data.
- **Candidate migration:** a new migration that is not part of the baseline yet.
- **Runtime:** the disposable local database where the rehearsal happens.

The baseline may contain synthetic data or properly sanitized production-shaped data.
Start with synthetic data. Real source preparation is opt-in and requires separate
source-owner approval; see [Standalone workflow](docs/standalone-workflow.md).

## The normal workflow

1. Run `npx rehearsal`.
2. Review the generated local-only configuration, or let the guide create it when the
   install hook safely skipped it.
3. Review the sanitization policy and create the baseline.
4. Review the exact candidate migration list.
5. Run the rehearsal and your application proof.
6. Choose **Open the sandbox app** for hands-on testing, then verify, reset, stop, or
   discard the runtime.

`npx rehearsal open` starts and verifies the existing local runtime, keeps the configured
app available until you press `Ctrl+C`, and preserves database and Storage changes for
the next session. Core 2 stops database targets after application exit by default,
and after an automated run completes. Data is retained. Set `lifecycle.open` or
`lifecycle.run` to `keep-until-stop` only when services should remain running; see
[the lifecycle settings](docs/configuration.md).

For an approved production-shaped copy, the optional sequence is `source plan`, `source
apply`, `refresh`, and `source retire`. `refresh` verifies the replacement before it
resets the local runtime or removes an old copy. Every source-side or identity change has
its own exact confirmation digest.

When local disk space gets tight, choose **Clean up disk space** in the guide. Rehearsal
previews old baseline generations first and keeps runtime or shared-image removal
explicit.

Run `npx rehearsal environments` for a read-only view of this project's owned runtimes,
container state, current owned-container CPU and memory, Docker resource totals, and
measurable Colima disk capacity. Rehearsal
warns before the disk becomes critical and refuses expensive startup without configured
headroom. PostgreSQL uses one container for SQL-only proofs; Supabase's default
`application` profile keeps application services while omitting development-only extras.
Optional idle shutdown can stop only a Colima boot Rehearsal proves it started, and only
after every container on the shared engine is already stopped.

Press `Ctrl+Z` at any guided prompt to exit the whole session. Choose **Get help**, or run
`npx rehearsal support`, to create a privacy-safe diagnostic report.

## What Rehearsal protects

- The database listens only on your computer.
- Hosted database credentials are removed from child processes.
- The approved baseline and migration history are checksum-verified.
- A changed migration produces a new approval digest.
- Failed migrations cannot leave a runtime marked as trusted.
- Runtime cleanup targets only resources carrying the exact Rehearsal labels.

Rehearsal does not prove that a migration is correct for every user workflow. Your
project's proof command should test the behavior that matters, not only whether a page
loads.

## Supported today

| Environment                                      | Support                                       |
| ------------------------------------------------ | --------------------------------------------- |
| Supabase CLI projects                            | Supported                                     |
| Ordinary PostgreSQL in local Docker              | Supported                                     |
| SQLite files                                     | Core 2.3.0; [qualified scope](docs/sqlite.md) |
| macOS and Linux                                  | Supported                                     |
| Windows via WSL 2 on its Linux filesystem        | Compatibility preview                         |
| Native Windows runtime                           | Not yet supported; use WSL 2                  |
| Hosted database URLs                             | Intentionally rejected                        |
| Optional read-only PostgreSQL source preparation | Explicit opt-in beta                          |
| MySQL, MongoDB, and other database families      | Not yet supported                             |

See [COMPATIBILITY.md](COMPATIBILITY.md) for the exact support contract.
Native Windows metadata commands are not database-runtime support. For Windows, follow
the [WSL 2 setup path](docs/getting-started.md#windows-use-a-wsl-2-linux-workspace):
Linux Node, project files and Docker must live in the Linux execution environment.
Core 1.0.1 and editor 0.1.21 add explicit platform guidance/refusal; older immutable
releases retain their original behavior. Mobile, browser-only and unlisted systems are
not implied by desktop or Linux compatibility.

## Documentation

Start here:

- [Documentation home](docs/index.md) — choose the shortest path for your goal
- [Shipped features](docs/capabilities.md) — see the current Core and Starter capabilities
- [Getting started](docs/getting-started.md) — set up your own project
- [VS Code extension](docs/vscode.md) — use the project-aware visual workbench
- [Safe hands-on tutorial](docs/tutorial.md) — try the full flow in a disposable project
- [Troubleshooting](docs/troubleshooting.md) — fix common setup problems
- [Updates](docs/updating.md) — update the CLI or extension without resetting data
- [Next steps](docs/roadmap.md) — see the current product sequence

Reference:

- [CLI commands](docs/commands.md)
- [Configuration](docs/configuration.md)
- [Container runtime lifecycle](docs/runtime-lifecycle.md) — keep Docker and Supabase use on demand
- [TypeScript types](docs/typescript.md)
- [Baselines](docs/baselines.md)
- [Sanitization](docs/sanitization.md)
- [Security model](docs/security-model.md)
- [Project adapters](docs/adapters.md)
- [Production data boundary](docs/production-source.md)
- [Standalone workflow and security gates](docs/standalone-workflow.md)
- [Runtime and local identity policies](docs/runtime-policies.md)
- [Glossary](docs/glossary.md)
- [Stability and the first stable release](docs/stability.md)

For maintainers developing and publishing Rehearsal:

- [Repository architecture](docs/architecture.md)
- [Maintainer release process](docs/releasing.md)

## Getting support

Run:

```bash
npx rehearsal support
```

Review the result, then include it in a
[GitHub issue](https://github.com/Ddupasquier/rehearsal-db/issues). Never share database
rows, credentials, connection strings, private migrations, or baseline files. Security
problems belong in the private process described in [SECURITY.md](SECURITY.md).

## For contributors

Use a supported Node.js release (22, 24, or 26), run `npm ci`, then run:

```bash
npm run check
npm run test:fixture:standalone
npm run test:fixture:postgresql
npm run test:fixture
```

The fixture commands install the packed package into clean synthetic projects. They do
not connect to hosted services. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full rules.

Preview the styled documentation site locally with:

```bash
npm run docs:preview
```
