/** Run one PostgreSQL command in an interruptible process owned by Rehearsal. */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { MigrationFileEntry } from "../../runtime/migrations/migration_history.mjs";
import {
  isMigrationWorkspacePath,
  parseMigrationFailureSource,
  type MigrationFailureSource,
} from "../../runtime/migrations/migration_failure_source.mjs";
import {
  DbmateFormatError,
  dbmateFormatRefusal,
  dbmateUpScript,
} from "../../runtime/migrations/formats/dbmate_format.mjs";
import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
} from "../../shared/cancellation.mjs";
import { withOwnedProcessDeadline } from "../../shared/owned_process_deadline.mjs";
import { runOwnedProcess } from "../../shared/owned_process.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import { runtimeDockerEnvironment } from "../../runtime/engines/local_docker_context.mjs";
import { captureRuntimeStartupOwnership } from "../../runtime/lifecycle/runtime_startup_ownership.mjs";
import {
  diagnoseMigrationFailure,
  renderMigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";
import {
  isMigrationFailureFilename,
  migrationFailureFrames,
  providerErrorDetailRequested,
  readProviderError,
  readPsqlFailureLine,
  readPsqlQueryLine,
} from "../../runtime/migrations/migration_failure_location.mjs";
import { renderMigrationTimeBudgetStop } from "../../runtime/migrations/migration_time_budget.mjs";
import { golangMigrateUpScript } from "../../runtime/migrations/formats/golang_migrate_format.mjs";
import {
  FlywayFormatError,
  flywayFormatRefusal,
  flywayMigrationScript,
} from "../../runtime/migrations/formats/flyway_format.mjs";

export const POSTGRESQL_COMMAND_BUDGETS = Object.freeze({
  metadata: 10_000,
  sql: 120_000,
  migration: 120_000,
  startup: 120_000,
  cleanup: 45_000,
  restore: 900_000,
});
export type PostgresqlCommandPurpose = keyof typeof POSTGRESQL_COMMAND_BUDGETS;
export class PostgresqlTransportError extends AggregateError {
  constructor() {
    super(
      [],
      "The local PostgreSQL command transport failed or was interrupted. Runtime state is unconfirmed; preserve its resources and recovery files before retrying. Provider output and command arguments are withheld.",
    );
    this.name = "PostgresqlTransportError";
  }
}
export const postgresqlTransportFailure = () => new PostgresqlTransportError();

/**
 * The command was still running when its budget ended, and was stopped. The backend may
 * still finish what it was sent, so this is no more a negative answer than any other
 * transport failure, and it reads the same unless a caller names what ran out of time.
 */
export class PostgresqlCommandBudgetError extends PostgresqlTransportError {
  readonly purpose: PostgresqlCommandPurpose;
  readonly budgetMilliseconds: number;
  constructor(purpose: PostgresqlCommandPurpose, budgetMilliseconds: number) {
    super();
    this.name = "PostgresqlCommandBudgetError";
    this.purpose = purpose;
    this.budgetMilliseconds = budgetMilliseconds;
  }
}

/** One finite budget, including owned TERM/KILL retirement; cancellation remains observable. */
export const withPostgresqlDeadline = async <T,>(
  purpose: PostgresqlCommandPurpose,
  operation: (signal: AbortSignal) => Promise<T>,
  {
    signal = getOperationCancellationSignal(),
    timeoutMilliseconds = POSTGRESQL_COMMAND_BUDGETS[purpose],
  }: { signal?: AbortSignal; timeoutMilliseconds?: number } = {},
): Promise<T> => {
  if (
    !Number.isSafeInteger(timeoutMilliseconds) ||
    timeoutMilliseconds <= 0 ||
    timeoutMilliseconds > POSTGRESQL_COMMAND_BUDGETS[purpose]
  )
    throw postgresqlTransportFailure();
  let budgetEnded = false;
  try {
    return await withOwnedProcessDeadline(
      {
        timeoutMilliseconds,
        ...(signal ? { signal } : {}),
        onExpired: () => {
          budgetEnded = true;
        },
      },
      operation,
    );
  } catch (error) {
    if (error instanceof AggregateError && budgetEnded)
      throw new PostgresqlCommandBudgetError(purpose, timeoutMilliseconds);
    if (
      error instanceof AggregateError &&
      !(error instanceof PostgresqlTransportError)
    )
      throw postgresqlTransportFailure();
    throw error;
  }
};

export interface PostgresqlCommandOptions {
  readonly cwd: string;
  readonly capture?: boolean;
  readonly input?: string | AsyncIterable<string>;
  readonly allowFailure?: boolean;
  readonly purpose?: PostgresqlCommandPurpose;
  readonly timeoutMilliseconds?: number;
  readonly signal?: AbortSignal;
  readonly environment?: NodeJS.ProcessEnv;
  readonly runProcessImplementation?: typeof runOwnedProcess;
}
export const runPostgresqlCommand = async (
  command: string,
  args: readonly string[],
  {
    cwd,
    input,
    allowFailure = false,
    purpose = "metadata",
    timeoutMilliseconds,
    signal,
    environment,
    runProcessImplementation = runOwnedProcess,
  }: PostgresqlCommandOptions,
) => {
  if (
    command === "docker" &&
    (["run", "start"].includes(args[0] ?? "") ||
      (args[0] === "container" && args[1] === "rm"))
  )
    captureRuntimeStartupOwnership();
  return withPostgresqlDeadline(
    purpose,
    async (activeSignal) => {
      let result;
      try {
        result = await runProcessImplementation({
          command,
          args,
          cwd,
          env:
            environment ??
            createCleanProcessEnvironment({
              overrides: command === "docker" ? runtimeDockerEnvironment() : {},
            }),
          ...(input === undefined ? {} : { input }),
          stdin: "ignore",
          signal: activeSignal,
          cancellationGraceMs: 1_000,
          closeTimeoutMilliseconds: 1_000,
          maxOutputBytes:
            purpose === "metadata" ? 1024 * 1024 : 16 * 1024 * 1024,
        });
      } catch {
        throw postgresqlTransportFailure();
      }
      // A signalled, failed-to-spawn, timed-out or overflowing client is never an ordinary negative probe.
      if (
        activeSignal.aborted ||
        result.error ||
        result.signal ||
        !Number.isInteger(result.status)
      )
        throw postgresqlTransportFailure();
      if (!allowFailure && result.status !== 0)
        throw postgresqlTransportFailure();
      return result;
    },
    {
      ...(signal ? { signal } : {}),
      ...(timeoutMilliseconds === undefined ? {} : { timeoutMilliseconds }),
    },
  );
};

/** How the local application and tests reach the disposable database. */
export interface PostgresqlDatabaseEnvironment {
  readonly databaseUrl: string;
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
}

export const postgresqlDatabaseEnvironment = ({
  database,
  databaseUser,
  databasePort,
  password,
}: {
  database: string;
  databaseUser: string;
  databasePort: number;
  password: string;
}): PostgresqlDatabaseEnvironment => ({
  databaseUrl: [
    "postgresql://",
    databaseUser,
    ":",
    encodeURIComponent(password),
    "@127.0.0.1:",
    databasePort,
    "/",
    database,
    "?sslmode=disable",
  ].join(""),
  host: "127.0.0.1",
  port: databasePort,
  database,
  user: databaseUser,
  password,
});

export const postgresqlPsqlArguments = ({
  containerName,
  database,
  databaseUser,
  purpose = "sql",
  verbosity = "sqlstate",
}: {
  containerName: string;
  database: string;
  databaseUser: string;
  purpose?: "sql" | "migration" | "restore";
  /** `verbose` adds the message and SQL excerpt to stderr, which Rehearsal still withholds. */
  verbosity?: "sqlstate" | "verbose";
}) => [
  "exec",
  "--interactive",
  "--env",
  "PGCONNECT_TIMEOUT=5",
  "--env",
  `PGOPTIONS=-c statement_timeout=${POSTGRESQL_COMMAND_BUDGETS[purpose]} -c lock_timeout=10000 -c idle_in_transaction_session_timeout=120000`,
  containerName,
  "psql",
  "--quiet",
  "--no-psqlrc",
  "--no-align",
  "--tuples-only",
  "--set",
  "ON_ERROR_STOP=1",
  "--set",
  `VERBOSITY=${verbosity}`,
  "--username",
  databaseUser,
  "--dbname",
  database,
  // Reading the piped bytes as a script makes psql prefix errors with
  // `psql:<stdin>:<line>:`, which names where a migration failed.
  ...(purpose === "migration" ? ["--file=-"] : []),
];
/** Custom project adapters retain their existing synchronous callback only. */
export const runPostgresqlAdapterSql = (
  args: readonly string[],
  sql: string,
  cwd: string,
  spawnImplementation: typeof spawnSync = spawnSync,
): string => {
  throwIfOperationCancelled();
  const result = spawnImplementation("docker", args, {
    cwd,
    encoding: "utf8",
    input: sql,
    env: createCleanProcessEnvironment({
      overrides: runtimeDockerEnvironment(),
    }),
    timeout: POSTGRESQL_COMMAND_BUDGETS.sql,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  throwIfOperationCancelled();
  if (result.error || result.signal || result.status !== 0)
    throw postgresqlTransportFailure();
  return result.stdout;
};

export const runOwnedPostgresqlSql = async ({
  containerName,
  database,
  databaseUser,
  repositoryRoot,
  sql,
  migrationKind,
  migrationSource,
  migrationFilename,
  failureLine = "script",
  providerErrorDetail = providerErrorDetailRequested(),
  runProcessImplementation = runOwnedProcess,
}: {
  containerName: string;
  database: string;
  databaseUser: string;
  repositoryRoot: string;
  sql: string;
  migrationKind: "baseline" | "candidate";
  migrationSource?: MigrationFailureSource;
  /** The reviewed file these bytes came from, named with psql's line when it fails. */
  migrationFilename?: string;
  /**
   * Where a failure's line comes from: the script line psql names, or, for a file
   * sent as one query, psql's `LINE n:` within it, or a format's own reading of
   * both. All but the script line need verbose errors, whose excerpt is read for
   * its number only; stderr is never shown.
   */
  failureLine?: "script" | "query" | ((stderr: string) => number | null);
  /** Report the provider's first error line in its frame; off unless the CLI asked. */
  providerErrorDetail?: boolean;
  runProcessImplementation?: typeof runOwnedProcess;
}): Promise<void> => {
  const result = await runPostgresqlCommand(
    "docker",
    postgresqlPsqlArguments({
      containerName,
      database,
      databaseUser,
      purpose: "migration",
      verbosity:
        providerErrorDetail || failureLine !== "script"
          ? "verbose"
          : "sqlstate",
    }),
    {
      cwd: repositoryRoot,
      input: sql,
      purpose: "migration",
      allowFailure: true,
      runProcessImplementation,
    },
  ).catch((error: unknown) => {
    // The file ran out of time; any other transport failure keeps its own report.
    if (!(error instanceof PostgresqlCommandBudgetError)) throw error;
    throw new Error(
      [
        renderMigrationTimeBudgetStop({
          kind: migrationKind,
          engine: "PostgreSQL",
          budgetMilliseconds: error.budgetMilliseconds,
        }),
        ...migrationFailureFrames({
          location:
            migrationFilename !== undefined &&
            isMigrationFailureFilename(migrationFilename)
              ? {
                  schemaVersion: 1,
                  filename: migrationFilename,
                  statement: null,
                  line: null,
                }
              : undefined,
          providerError: undefined,
        }),
      ].join("\n"),
    );
  });
  throwIfOperationCancelled();
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      [
        `The ${migrationKind === "candidate" ? "confirmed candidate" : "baseline"} PostgreSQL migration failed (exit ${Number.isInteger(result.status) ? result.status : "unknown"}; stderr ${result.stderrByteCount} bytes). SQL and provider output are withheld.`,
        renderMigrationFailureDiagnostic({
          ...diagnoseMigrationFailure({
            provider: "postgresql",
            stderr: result.stderr,
          }),
          ...(migrationSource === undefined
            ? {}
            : { source: parseMigrationFailureSource(migrationSource) }),
        }),
        ...migrationFailureFrames({
          location:
            migrationFilename !== undefined &&
            isMigrationFailureFilename(migrationFilename)
              ? {
                  schemaVersion: 1,
                  filename: migrationFilename,
                  statement: null,
                  line:
                    typeof failureLine === "function"
                      ? failureLine(result.stderr)
                      : failureLine === "query"
                        ? readPsqlQueryLine(result.stderr)
                        : readPsqlFailureLine(result.stderr),
                }
              : undefined,
          providerError: providerErrorDetail
            ? readProviderError({
                provider: "postgresql",
                stderr: result.stderr,
              })
            : undefined,
        }),
      ].join("\n"),
    );
  }
};

/** A dbmate file runs only its up blocks; a draft records no dbmate history. */
const dbmateScript = (
  sql: string,
  migration: MigrationFileEntry,
  recordHistory: boolean,
) => {
  try {
    return dbmateUpScript({
      text: sql,
      version: migration.version,
      recordHistory,
    });
  } catch (error) {
    if (error instanceof DbmateFormatError)
      throw dbmateFormatRefusal(migration.filename, error);
    throw error;
  }
};

export const runOwnedPostgresqlMigration = async ({
  migration,
  directory,
  migrationKind,
  migrationFormat,
  ...options
}: Omit<
  Parameters<typeof runOwnedPostgresqlSql>[0],
  "sql" | "migrationSource" | "migrationFilename" | "failureLine"
> & {
  migration: MigrationFileEntry;
  directory: string;
  /** A tool format whose history rows Rehearsal writes; a draft records none. */
  migrationFormat?: {
    readonly kind: "dbmate" | "golang-migrate" | "flyway";
    readonly recordHistory: boolean;
  };
}): Promise<void> => {
  const path = join(directory, migration.filename);
  const canonicalPath = await realpath(path);
  const bytes = await readFile(canonicalPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== migration.fileSha256)
    throw new Error(
      "The reviewed migration file changed before execution. Review the new exact plan before retrying; no migration SQL was started.",
    );
  const sql = bytes.toString("utf8");
  if (!Buffer.from(sql, "utf8").equals(bytes))
    throw new Error(
      "The reviewed migration file is not valid UTF-8. Save it as UTF-8 and review the new exact plan before retrying; no migration SQL was started.",
    );
  const canonicalRoot = await realpath(options.repositoryRoot);
  const local = relative(canonicalRoot, canonicalPath).split(sep).join("/");
  let migrationSource: MigrationFailureSource | undefined;
  try {
    migrationSource = parseMigrationFailureSource({
      schemaVersion: 1,
      kind: migrationKind,
      filename: migration.filename,
      sha256,
      workspaceRelativePath:
        migrationKind === "candidate" && isMigrationWorkspacePath(local)
          ? local
          : null,
      line: null,
      column: null,
      evidence: "owned_execution_input",
    });
  } catch {
    /* Unsupported names omit telemetry, not previously permitted SQL execution. */
  }
  if (migrationFormat?.kind === "flyway") {
    let flyway: ReturnType<typeof flywayMigrationScript>;
    try {
      flyway = flywayMigrationScript({
        text: sql,
        version: migration.version,
        name: migration.name,
        filename: migration.filename,
        recordHistory: migrationFormat.recordHistory,
      });
    } catch (error) {
      if (error instanceof FlywayFormatError)
        throw flywayFormatRefusal(migration.filename, error);
      throw error;
    }
    await runOwnedPostgresqlSql({
      ...options,
      migrationKind,
      sql: flyway.script,
      migrationFilename: migration.filename,
      failureLine: flyway.failureLine,
      ...(migrationSource === undefined ? {} : { migrationSource }),
    });
    return;
  }
  await runOwnedPostgresqlSql({
    ...options,
    migrationKind,
    sql:
      migrationFormat?.kind === "dbmate"
        ? dbmateScript(sql, migration, migrationFormat.recordHistory)
        : migrationFormat?.kind === "golang-migrate"
          ? golangMigrateUpScript({
              text: sql,
              version: migration.version,
              recordHistory: migrationFormat.recordHistory,
            })
          : sql,
    migrationFilename: migration.filename,
    failureLine:
      migrationFormat?.kind === "golang-migrate" ? "query" : "script",
    ...(migrationSource === undefined ? {} : { migrationSource }),
  });
};
