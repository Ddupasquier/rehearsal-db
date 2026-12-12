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

Most migration tests start with an empty database. Production does not. Existing rows,
relationships, identities and migration history are where risky changes break.

**Rehearsal tests database changes against a useful local copy.** It restores a reviewed,
sanitized baseline into a disposable PostgreSQL, Supabase or SQLite sandbox, applies the
exact migrations you approve, and runs your application's own proof.

## Ready to use today

- Prepare verified baselines with privacy transformations and representative datasets.
- Review SQL, **Prisma Migrate 7** or **Prisma 8 RC** migrations, Drizzle PostgreSQL
  histories or **Knex** PostgreSQL migrations. Prisma 8 uses a separate compiled-graph
  workflow; see its [supported profile and limits](docs/configuration.md#native-prisma-8-migrations).
  Knex migrations run in an [isolated worker](docs/configuration.md#native-knex-migrations),
  never on your machine.
- Run your application tests, HTTP checks and hands-on sandbox sessions, each ending
  with a one-line [result](docs/commands.md#run-results).
- Rehearse pull requests [in CI](docs/ci.md) with committed synthetic records.
- Inspect [command requirements](docs/commands.md#command-capabilities-and-recorded-receipts), migration risks and local resources.
- Use the CLI or a [free VS Code workbench](docs/vscode.md).

The [capability catalog](docs/capabilities.md) records released versions, available
features and toolchain support. The CLI is free and [MIT-licensed](LICENSE); included
Starter features are free indefinitely for personal or commercial development, with no
account, card or trial.

## What you need

For PostgreSQL or Supabase:

- Node.js 22, 24 or 26 and npm; Node.js 24 LTS is recommended.
- A running Docker-compatible engine.
- Migration files and a project test command that checks the affected behavior.
- Supabase CLI for a Supabase project, or the local `postgres:17-alpine` image for
  PostgreSQL. See [setup requirements](docs/getting-started.md#1-check-the-required-tools).

[SQLite has separate native requirements](docs/sqlite.md#requirements) and needs no Docker.

## Try it first

See a complete rehearsal on bundled sample data before you set anything up:

```bash
npx @rehearsal-db/core try
```

It needs no project, Docker or database server. It rehearses a small synthetic SQLite
sample in a temporary folder, then removes the folder. It runs on macOS, Linux or WSL 2
with a Node.js release whose [SQLite is qualified](docs/sqlite.md#requirements), and
otherwise says what to install. [How `try` works](docs/commands.md#try-a-sample-rehearsal).

## Quick start

From your project directory:

```bash
npm install --save-dev @rehearsal-db/core
npx @rehearsal-db/core setup
```

`setup` detects your database and migrations and previews a commented
`rehearsal.config.mjs` and local runtime files. Review its `CHECK` markers, migration
paths, application commands and ports, then create the files with
`npx @rehearsal-db/core setup --write`. Existing configurations are never overwritten.
The guide (`npx @rehearsal-db/core`) offers the same step as **Set the stage**.

Core 2.9.0 and later have no install script. If npm, pnpm or Bun reports that it
blocked the install script of an earlier release, leave it blocked: `setup` does the
same work.

Continue with [Getting started](docs/getting-started.md). The
[synthetic hands-on tutorial](docs/tutorial.md) is the full walkthrough. Optional
readable setup helpers are available for [Windows / WSL 2](installers/windows/README.md),
[macOS](installers/macos/README.md) and [Linux](installers/linux/README.md).
They check prerequisites by default; installation requires an explicit option.

## The normal workflow

Start with synthetic data. The guide walks you through configuration, a sanitized
baseline, approval of candidate migrations and your application proof. Source data
needs separate owner approval; see the [production data boundary](docs/production-source.md).

Opening the sandbox keeps the app available until `Ctrl+C`. **Stop** retains local
edits; **Reset** replaces them with the baseline; **Discard** removes the project's
disposable runtime and volume. See [runtime lifecycle](docs/runtime-lifecycle.md)
before using destructive actions.

## What Rehearsal protects

- Normal rehearsal commands use local targets and reject hosted database URLs.
- Hosted credentials are removed from child processes.
- Baselines and migration history are checksum-verified; changed inputs require new approval.
- Failed migrations cannot leave a runtime marked as trusted.
- Cleanup is limited to resources with the exact Rehearsal ownership labels.

Interactive commands make a brief npm check for newer Rehearsal releases. Turn it off
with `REHEARSAL_UPDATE_CHECK=off` or in the guide's **Check for updates**; see
[Updating](docs/updating.md).

Rehearsal is not a backup system or a production deployment tool. Work on a branch and
keep a project backup. A successful rehearsal only proves the behavior your tests and
checks exercise; it does not cover every user workflow.

## Supported today

| Environment                                  | Support                                             |
| -------------------------------------------- | --------------------------------------------------- |
| PostgreSQL, Supabase and scoped SQLite files | Supported; see each target's limits                 |
| macOS and Linux                              | Supported                                           |
| Windows via WSL 2 on its Linux filesystem    | Compatibility preview                               |
| Native Windows database runtime              | Use WSL 2                                           |
| Hosted database URLs                         | Intentionally rejected by normal rehearsal commands |
| MySQL, MongoDB and other database families   | Not yet supported                                   |

[COMPATIBILITY.md](COMPATIBILITY.md) owns the exact host and toolchain contract. General
platform support does not qualify every native integration. Follow the
[WSL 2 setup path](docs/getting-started.md#windows-use-a-wsl-2-linux-workspace)
for Windows projects.

## Next steps

- [Set up your project](docs/getting-started.md)
- [Try a disposable tutorial](docs/tutorial.md)
- [Use VS Code Starter](docs/vscode.md)

The [documentation index](docs/README.md) links the command, configuration, safety and
troubleshooting references. See [Updates](docs/updating.md) before changing versions,
and the [roadmap](docs/roadmap.md) for intended work.

## Getting support

Run:

```bash
npx @rehearsal-db/core support
```

Review the result, then include it in a
[GitHub issue](https://github.com/Ddupasquier/rehearsal-db/issues). Never share database
rows, credentials, connection strings, private migrations, or baseline files. Security
problems belong in the private process described in [SECURITY.md](SECURITY.md).

## For contributors

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, checks and documentation preview.
