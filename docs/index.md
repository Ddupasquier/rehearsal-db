# Rehearsal documentation

## Why an empty database is not enough

Rehearsal restores a reviewed, sanitized baseline into a disposable local database,
applies the migrations you approve and runs your application's proof. Existing rows
and relationships expose problems that an empty-database test can miss.

Use the free [MIT CLI](https://www.npmjs.com/package/@rehearsal-db/core) or
[VS Code Starter](vscode.md), free indefinitely for personal and commercial development
without an account, card or trial.

## Pick the path that fits today

| I want to…                               | Go here                                                                                                   |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| See what ships and what comes next       | [Released capabilities](capabilities.md) and [Roadmap](roadmap.md)                                        |
| Rehearse an owned SQLite file            | [SQLite workflow and limits](sqlite.md)                                                                   |
| Set up my own project                    | [Getting started](getting-started.md)                                                                     |
| Use the free visual workbench in VS Code | [Install VS Code Starter](vscode.md)                                                                      |
| Try Rehearsal without touching my app    | [`try` a sample rehearsal](commands.md#try-a-sample-rehearsal), then the [hands-on tutorial](tutorial.md) |
| Check changes, compatibility or updates  | [Releases and updates](updating.md)                                                                       |
| Understand what makes a copy safe        | [Baselines](baselines.md) and [Sanitization](sanitization.md)                                             |
| Look up a command or setting             | [CLI commands](commands.md) and [Configuration](configuration.md)                                         |
| Reduce Docker and Supabase resource use  | [Container runtime lifecycle](runtime-lifecycle.md)                                                       |
| Add editor and compiler type checks      | [TypeScript](typescript.md)                                                                               |
| Fix something that did not work          | [Troubleshooting](troubleshooting.md)                                                                     |

## The short version

1. **Prepare** a safe baseline.
2. **Review** the exact candidate migrations.
3. **Run** them in a disposable local database.
4. **Prove** the application behavior that matters.
5. **Open** the sandbox for hands-on testing.

## Safety is part of the workflow

Normal rehearsals stay local and deploy nothing. Checksums, exact approval digests and
owned cleanup protect separate boundaries; your proof determines which behavior is tested.
Start with synthetic data. Read [Production-shaped preparation](production-source.md)
before granting any source access.

## Still unsure where to begin?

If your project already has Core installed, open its interactive guide below.
Otherwise, begin with [installation](getting-started.md).

```bash
npx @rehearsal-db/core
```

It reads the project state, explains the next safe step, and keeps the full command
reference available when you need it.
