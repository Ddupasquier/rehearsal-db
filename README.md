<p align="center">
  <img src="https://raw.githubusercontent.com/Ddupasquier/rehearsal-db/main/docs/site/logo-mark.svg" width="104" height="104" alt="Rehearsal logo" />
</p>

<h1 align="center">Rehearsal</h1>

<p align="center"><strong>Your migration passed on an empty database. Production won't be empty.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rehearsal-db/core"><img alt="npm version" src="https://img.shields.io/npm/v/%40rehearsal-db%2Fcore?style=flat-square&logo=npm&logoColor=white&labelColor=1c2a34&color=287b5c" /></a>
  <a href="https://www.npmjs.com/package/@rehearsal-db/core"><img alt="Monthly npm downloads" src="https://img.shields.io/npm/dm/%40rehearsal-db%2Fcore?style=flat-square&logo=npm&logoColor=white&label=downloads&labelColor=1c2a34&color=287b5c" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/npm/l/%40rehearsal-db%2Fcore?style=flat-square&labelColor=1c2a34&color=287b5c" /></a>
  <a href="https://ddupasquier.github.io/rehearsal-db/"><img alt="Read the documentation" src="https://img.shields.io/badge/docs-read_the_guide-269fab?style=flat-square&labelColor=1c2a34" /></a>
</p>

<p align="center">
  <a href="https://ddupasquier.github.io/rehearsal-db/">Read the documentation</a> ·
  <a href="https://ddupasquier.github.io/rehearsal-db/vscode/">Free VS Code Starter</a> ·
  <a href="https://ddupasquier.github.io/rehearsal-db/capabilities/">Shipped features</a> ·
  <a href="https://www.npmjs.com/package/@rehearsal-db/core">View on npm</a> ·
  <a href="https://github.com/Ddupasquier/rehearsal-db">Source on GitHub</a> ·
  <a href="https://github.com/Ddupasquier/rehearsal-db/issues">Report a problem</a>
</p>

When you change your database's structure, such as adding a column or making a field
required, you write a **migration**: a small script that makes the change. Most
developers test migrations on an empty local database, where almost anything passes.
Your real database has rows in it, and those rows are where migrations break.

**Rehearsal lets you try the change first, on your own computer.** It fills a throwaway
copy of your database with safe sample data, applies your new migrations to it and runs
your tests. If something breaks, it breaks there, not in production.

## See it in one minute

```bash
npx @rehearsal-db/core try
```

This runs a complete rehearsal on a small sample library database that comes with
Rehearsal. You don't need a project, Docker or a database server, and nothing outside a
temporary folder changes. It works on macOS, Linux and Windows inside WSL 2; if your
Node.js version can't run it, `try` says what to install.
[What `try` does](docs/commands.md#try-a-sample-rehearsal).

## Use it in your project

You need:

- **Node.js 22, 24 or 26** with npm. Node.js 24 is recommended.
- **A project with migration files** for PostgreSQL, Supabase or SQLite.
- **Docker**, or another Docker-compatible app, running, for PostgreSQL and Supabase.
  SQLite doesn't need it.

From your project's folder, run:

```bash
npm install --save-dev @rehearsal-db/core
npx @rehearsal-db/core
```

The second command opens Rehearsal's guide in your terminal. It looks at your project
and offers one next step at a time: create the settings file, prepare safe sample data,
then run your first rehearsal. Nothing changes until you confirm a step.

[Getting started](docs/getting-started.md) explains each step. Want to practice first?
The [hands-on tutorial](docs/tutorial.md) uses a throwaway example project. Prefer your
editor? The free [VS Code extension](docs/vscode.md) shows the same steps as a dashboard.

## What it works with

| What                      | Support                                                                  |
| ------------------------- | ------------------------------------------------------------------------ |
| Databases                 | PostgreSQL, Supabase and SQLite files                                    |
| Migrations                | Plain SQL with any of them; on PostgreSQL, also Prisma, Drizzle and Knex |
| Computers                 | macOS and Linux; Windows through WSL 2, as a preview                     |
| Hosted database URLs      | Intentionally rejected by everyday commands                              |
| MySQL, MongoDB and others | Not supported yet                                                        |

Each tool has its own limits: the [capability catalog](docs/capabilities.md) lists them
and [COMPATIBILITY.md](COMPATIBILITY.md) has the exact versions.

## How it keeps you safe

- **It works on your computer.** Rehearsal's everyday commands refuse addresses of
  hosted databases, so a rehearsal can't reach production, and they remove hosted
  credentials from the commands they start.
- **It starts from sample data you've reviewed**, not a raw copy of production. Using a
  copy of real data is a separate step that needs your explicit approval; see
  [preparing real data](docs/production-source.md).
- **It runs only the migrations you approve.** If a file changes afterward, it asks
  again.
- **It cleans up only what it created**, and a failed migration never leaves a database
  marked as good.

A passing rehearsal proves what your tests check, and nothing more. Rehearsal is not a
backup system or a deployment tool, so keep your project in Git and back up your data.

When you use Rehearsal interactively, it makes a quick check with npm for a newer
version. Turn that off with `REHEARSAL_UPDATE_CHECK=off`; see [Updating](docs/updating.md).

## Free to use

The command-line tool is free and open source under the [MIT license](LICENSE). The VS
Code Starter extension is free indefinitely for personal and commercial work, with no
account, card or trial.

## Learn more

- [Getting started](docs/getting-started.md): set up your own project
- [Hands-on tutorial](docs/tutorial.md): practice on a throwaway project
- [VS Code extension](docs/vscode.md): the same workflow in your editor
- [Glossary](docs/glossary.md): the words Rehearsal uses, in plain language
- [Troubleshooting](docs/troubleshooting.md): fixes for common problems
- [All documentation](docs/README.md): commands, settings, safety and updates

See [Updating](docs/updating.md) before changing versions, and the
[roadmap](docs/roadmap.md) for what's coming.

## Get help

Run this in your project and read what it prints:

```bash
npx @rehearsal-db/core support
```

Then include it in a [GitHub issue](https://github.com/Ddupasquier/rehearsal-db/issues).
Never share database rows, credentials, connection strings, private migrations or
baseline files. Report security problems privately, as described in
[SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, checks and how to preview
the documentation.
