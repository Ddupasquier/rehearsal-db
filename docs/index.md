# Rehearsal documentation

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

## Already installed?

Run `npx @rehearsal-db/core` in your project folder to see the next step.
The [glossary](glossary.md) explains the terms in the guide.
