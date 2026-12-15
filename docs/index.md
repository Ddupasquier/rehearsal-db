# Rehearsal documentation

## Why an empty database is not enough

A **migration** is a small script that changes your database's structure, such as
adding a column or making a field required. You usually test it on an empty local
database, where it passes. Your real database is full of rows, some of them older or
messier than you remember, and a migration that works on an empty table can fail on
them.

Rehearsal gives you a place to find out first. It fills a throwaway copy of your
database with safe sample data, applies the migrations you approve and runs your tests,
all on your own computer. A rehearsal never touches your real database.

The command-line tool is [free and MIT-licensed](https://www.npmjs.com/package/@rehearsal-db/core),
and the [VS Code Starter](vscode.md) extension is free indefinitely for personal and
commercial work, with no account, card or trial.

## Start here

1. **See it work, in about a minute.** Run `npx @rehearsal-db/core try`. It rehearses a
   sample database that comes with Rehearsal, with nothing to set up.
   [What `try` does](commands.md#try-a-sample-rehearsal).
2. **Practice on a throwaway project.** The [hands-on tutorial](tutorial.md) walks
   through a passing rehearsal, a migration that fails on existing data and its fix.
3. **Use it in your own project.** Follow [Getting started](getting-started.md) in the
   terminal, or install the [VS Code extension](vscode.md) and follow its dashboard.

## How a rehearsal works

1. **Prepare a baseline.** A baseline is a saved starting point: safe sample rows plus
   a note of which migrations they already include. Every rehearsal starts from the
   same baseline, so results are repeatable.
2. **Review the new migrations.** Rehearsal lists the migrations your baseline doesn't
   include yet. You read the list and approve it.
3. **Run them on a throwaway database.** Rehearsal loads the baseline into a fresh local
   database and applies the approved migrations in order.
4. **Prove your app still works.** Rehearsal runs your project's test command against
   that database. The rehearsal passes only if your tests pass.
5. **Try it yourself.** Open your app against the rehearsed copy and click around.

New to these words? The [glossary](glossary.md) explains each one in plain language.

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

Rehearsal's everyday commands work only with databases on your computer and refuse
hosted database addresses. They deploy nothing. Start with made-up sample data; using a
copy of real data is a separate step with its own approval, explained in
[Production-shaped preparation](production-source.md).

A rehearsal proves what your tests check. It can't catch a problem that neither your
sample data nor your tests include.

## Already installed?

Open the guide from your project's folder:

```bash
npx @rehearsal-db/core
```

It reads your project, explains where you are and offers the next safe step.
