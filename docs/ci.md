# Rehearse in CI

The Rehearsal GitHub Action rehearses a pull request's pending migrations on a
GitHub-hosted runner with the free CLI. It needs no secrets and no access to your
production database.

On each run it:

1. Builds a baseline from synthetic or sanitized records committed to the repository.
2. Checks readiness with `rehearsal doctor`.
3. Lists the pending migrations with `rehearsal candidates` and confirms exactly that
   candidate digest.
4. Runs `rehearsal run`, including your application proof command.
5. Writes Rehearsal's [one-line result](commands.md#run-results), the confirmed
   migrations and their digests to the job summary.

The step fails when the rehearsal fails or Rehearsal is not ready, using Core's exit
code. When no migrations are pending, it succeeds without running.

## Before you add the workflow

- Install `@rehearsal-db/core` 2.7.0 or later as a dev dependency (2.8.0 or later for
  PostgreSQL: earlier releases can report a fresh runner's Docker engine as
  unavailable), and commit `rehearsal.config.mjs` and its sanitization policy.
- Commit the baseline inputs: records and a migration ledger. Use synthetic records, or
  sanitized records you have reviewed, as described in [Baselines](baselines.md). Never
  commit production data. For SQLite, the records are a small SQLite database file; see
  [SQLite migration history](sqlite.md#migration-history).
- Make sure the proof command works on a clean checkout after `npm ci`.

The action never uploads or downloads a baseline. Its saved result stays on the runner
and is removed with it.

## Migration tools

The baseline holds the migrations your committed ledger records as applied. Every
migration after the ledger's last entry, including the ones the pull request adds, is a
candidate the action rehearses.

| Migration tool                    | In the action                                                                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plain SQL on SQLite or PostgreSQL | Supported.                                                                                                                                          |
| Prisma Migrate 7                  | Supported.                                                                                                                                          |
| Drizzle and Knex                  | Supported from the first Core release after 2.10.0. Core 2.10.0 refuses a ledger that leaves migrations pending, so the step fails at the baseline. |
| Prisma 8 release candidate        | Not supported. Its baseline must hold every migration in the graph, so a pull request that adds one fails at the baseline.                          |

Knex migrations run in Rehearsal's isolated worker, and the runner must already have its
reviewed image. Pull it before the action step, next to the PostgreSQL image in the
[PostgreSQL example](#postgresql-example):

```yaml
- run: docker pull node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
```

When the step fails with "Rehearsal could not create the baseline from the committed
records.", nothing was rehearsed, and the lines under it give Core's reason. Usually the
committed ledger no longer matches the migrations it names, for example after an applied
migration was edited, or the policy's cutoff is not the ledger's last entry. Draft the
inputs again with [`baseline draft`](baselines.md#draft-the-first-baseline), or prepare
them as described in [Baselines](baselines.md), and commit them.

A migration that fails during the rehearsal fails the step. For plain SQL, the one-line
result in the job summary names the file and where the database stopped. Prisma
Migrate, Drizzle Kit and Knex apply migrations with their own tools, and Rehearsal
withholds their output, so the result names no file. Drizzle Kit and Knex apply all
pending migrations in one transaction and roll every one back when one fails, so the
database keeps no record of which migration stopped them.

## SQLite example

SQLite needs no Docker. Pin a Node.js release whose bundled SQLite Rehearsal has
[qualified](sqlite.md#requirements) on Ubuntu, such as Node.js 24.22.3 with Core 2.10.0.

```yaml
name: Rehearse migrations
on:
  pull_request:
    paths: ["migrations/**", "rehearsal/**", "rehearsal.config.mjs"]
permissions:
  contents: read
jobs:
  rehearse:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 24.22.3
      - run: npm ci
      - uses: Ddupasquier/rehearsal-db/github-action@a5999f3726293161acb13acffbb12d5581422579 # v2.10.0
        with:
          records: rehearsal/synthetic.sqlite
          ledger: rehearsal/sqlite-ledger.json
          core-version: 2.10.0
```

## PostgreSQL example

PostgreSQL uses the Docker engine that GitHub's Ubuntu runners provide. Rehearsal never
pulls images, so pull the one your configuration names before the action runs; the
default is `postgres:17-alpine`. The project's configured database port must be free on
the runner.

```yaml
name: Rehearse migrations
on:
  pull_request:
    paths: ["database/migrations/**", "rehearsal/**", "rehearsal.config.mjs"]
permissions:
  contents: read
jobs:
  rehearse:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 24
      - run: npm ci
      - run: docker pull postgres:17-alpine
      - uses: Ddupasquier/rehearsal-db/github-action@a5999f3726293161acb13acffbb12d5581422579 # v2.10.0
        with:
          records: rehearsal/synthetic-records.ndjson
          ledger: rehearsal/migration-ledger.json
          core-version: 2.10.0
```

## Inputs and outputs

| Input               | Required | Meaning                                                                                                                                      |
| ------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `records`           | Yes      | Project-relative path to committed records: NDJSON, or a SQLite database file.                                                               |
| `ledger`            | Yes      | Project-relative path to the migration ledger those records represent.                                                                       |
| `working-directory` | No       | Project folder that contains `rehearsal.config.mjs`. Default: the repository root.                                                           |
| `config`            | No       | Project-relative config path, passed as `--config`.                                                                                          |
| `core-version`      | No       | Exact Core version. If the project does not install Core, the action installs this version without install scripts. Otherwise it must match. |

| Output             | Meaning                                                                    |
| ------------------ | -------------------------------------------------------------------------- |
| `outcome`          | `passed`, `failed`, `cancelled`, or `none` when no migrations are pending. |
| `result-line`      | Rehearsal's one-line result.                                               |
| `candidate-sha256` | Digest of the candidate set that was confirmed and rehearsed.              |
| `candidate-count`  | Number of pending migrations.                                              |

## Security notes

- Grant only `contents: read`, and pin every action, including this one, to a full
  commit SHA.
- Inputs reach the action's script as environment variables, never as shell text. Paths
  must stay inside the project.
- Core keeps its local-only guarantees in CI: loopback-only service URLs and a clean
  child-process environment that omits hosted credentials. See the
  [security model](security-model.md).
- The confirmation step checks that the digest matches the files in this checkout. It
  does not replace code review of the migrations themselves.
