# Rehearsal documentation

Use this repository index to find a guide or reference. For a task-based starting point,
open the [documentation home](index.md).

## Getting started

| Your goal                           | Best next page                                                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------- |
| See what ships and what comes next  | [Released capabilities](capabilities.md) and [Roadmap](roadmap.md)                                        |
| Add Rehearsal to a project          | [Getting started](getting-started.md)                                                                     |
| Follow a walkthrough for your setup | [Choose your migration tool and database](capabilities.md#1-how-do-you-write-your-migrations)             |
| Use the visual database workbench   | [VS Code extension](vscode.md)                                                                            |
| Try it in a disposable project      | [`try` a sample rehearsal](commands.md#try-a-sample-rehearsal), then the [hands-on tutorial](tutorial.md) |
| Update an existing installation     | [Releases and updates](updating.md)                                                                       |
| Fix a setup or runtime problem      | [Troubleshooting](troubleshooting.md)                                                                     |
| Browse the friendlier web-docs home | [Documentation home](index.md)                                                                            |

## User reference

Look up only what you need for your next decision. Start with
[supported environments](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md),
[configuration](configuration.md) or [troubleshooting](troubleshooting.md).

### Data safety

- [Baselines](baselines.md) — the verified starting copy
- [Sanitization](sanitization.md) — what may enter that copy
- [Production-shaped preparation](production-source.md) — the optional source boundary
- [Security model](security-model.md) — the independent safety barriers
- [Standalone workflow](standalone-workflow.md) — the complete declarative contract

### Walkthroughs

- [PostgreSQL with SQL migrations](postgresql.md)
- [Supabase](supabase.md)
- [SQLite rehearsals](sqlite.md)
- [Prisma Migrate 7](prisma-7.md)
- [Prisma 8 release candidate](prisma-8.md)
- [Drizzle](drizzle.md)
- [Knex](knex.md)

### Commands and settings

- [CLI commands](commands.md)
- [Configuration](configuration.md)
- [Container runtime lifecycle](runtime-lifecycle.md)
- [TypeScript](typescript.md)
- [Runtime and identity policies](runtime-policies.md)
- [Database adapters](adapters.md)
- [Glossary](glossary.md)
- [Roadmap](roadmap.md)

## Maintainers

For people developing and publishing Rehearsal itself:

- [Repository architecture](https://github.com/Ddupasquier/rehearsal-db/blob/main/docs/architecture.md)
- [Building and testing](https://github.com/Ddupasquier/rehearsal-db/blob/main/CONTRIBUTING.md)
- [Release verification](stability.md)
- [Maintainers: publishing Rehearsal](https://github.com/Ddupasquier/rehearsal-db/blob/main/docs/releasing.md)

To preview the styled documentation locally, run `npm run docs:preview`, then open the
address it prints.
