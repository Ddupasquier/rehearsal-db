# Rehearsal documentation

## Start here

- **[Try a sample](commands.md#try-a-sample-rehearsal)** — Run the bundled SQLite example without a project or Docker.
- **[Set up your project](getting-started.md)** — Install Core and follow the terminal guide to your first result.
- **[Use VS Code](vscode.md)** — Install the free Starter extension and follow **Next best step** on the dashboard.

For the sample, use a [supported Node.js 24 or 26 build](sqlite.md#requirements)
with `lsof` and `ps`. Run the following command on macOS, Linux or Windows inside WSL 2.

```bash
npx @rehearsal-db/core try
```

To practice fixing a failed migration, follow the [PostgreSQL tutorial](tutorial.md)
with Docker.

## Why an empty database is not enough

Choose sample rows that exercise the change. Before adding a unique constraint,
include duplicate values. Before adding a foreign key, include a row whose parent
is missing.

## How a rehearsal works

1. Save the sample rows and their migration history as a **baseline**.
2. Review the migrations that come after it. Core loads the baseline into a fresh
   local database and applies those migrations in order.
3. Read the result of your tests. If something fails, fix it and repeat from the
   same baseline. You can also open your app against the rehearsed database.

Core is [MIT-licensed](https://www.npmjs.com/package/@rehearsal-db/core).
Starter is free indefinitely for personal and commercial development.

## Find an answer

| I want to…                                    | Go here                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| Fix something that didn't work                | [Troubleshooting](troubleshooting.md)                                  |
| Find the walkthrough for my database and tool | [Choose your path](capabilities.md#1-how-do-you-write-your-migrations) |
| See what Rehearsal supports today             | [Released capabilities](capabilities.md) and [Roadmap](roadmap.md)     |
| Understand what makes sample data safe        | [Baselines](baselines.md) and [Sanitization](sanitization.md)          |
| Look up a command or setting                  | [CLI commands](commands.md) and [Configuration](configuration.md)      |
| Rehearse pull requests automatically          | [Rehearse in CI](ci.md)                                                |
| Update Rehearsal                              | [Releases and updates](updating.md)                                    |
| Keep Docker and Supabase from using resources | [Container runtime lifecycle](runtime-lifecycle.md)                    |
| Add type checks to my settings file           | [TypeScript](typescript.md)                                            |

## Safety comes first

Core rejects hosted database targets during ordinary runs. Check that your app
and tests also use [local settings](troubleshooting.md#the-local-application-loads-a-hosted-value-from-env).
Start with fictional rows. [Preparing data from a real source](production-source.md)
requires separate approval.

The optional [GitHub Action](ci.md) runs automatically on a GitHub-hosted runner
using synthetic or reviewed, sanitized inputs you commit.

## Already installed?

Run `npx @rehearsal-db/core` in your project folder to see the next step.
The [glossary](glossary.md) explains the terms in the guide.
