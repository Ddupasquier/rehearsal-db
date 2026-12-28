/** Turn the SQLite manager's fixed failure lines into actionable errors; no other output crosses. */
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { missingSqliteBaseline } from "../../baseline/producers/sqlite_baseline.mjs";
import {
  SQLITE_MIGRATION_FAILURE_REASONS,
  type SqliteMigrationFailureReason,
} from "../../targets/sqlite/sqlite_worker_contract.mjs";
import { SqliteWorkerFailure } from "../../targets/sqlite/sqlite_worker_process.mjs";

const CODE =
  /^(SQLITE_(?:BASELINE_MISSING|SANDBOX_MISSING|SANDBOX_STALE|OWNERSHIP_UNPROVEN|RUNTIME_DIRTY|OPERATION_FAILED|MIGRATION_FAILED|BACKEND_UNAVAILABLE|WORKER_(?:MEMORY_LIMIT|MEMORY_OBSERVATION_FAILED|CLEANUP_UNCONFIRMED|CANCELLED|DEADLINE|TRANSPORT_FAILED|OUTPUT_LIMIT|RESULT_INVALID|INPUT_INVALID))):/mu;
/** The manager's one detail line for a failed migration; see `src/targets/sqlite.mts`. */
const MIGRATION =
  /^SQLITE_MIGRATION_FAILED: file=([A-Za-z0-9][A-Za-z0-9_.-]{0,250}\.sql) sha256=([a-f0-9]{64}) statement=(\d{1,7}) line=(\d{1,8}) code=(\d{1,5}) reason=([a-z-]{1,32})$/mu;

const PRIMARY_CODES: Readonly<Record<number, string>> = {
  1: "SQLITE_ERROR",
  5: "SQLITE_BUSY",
  6: "SQLITE_LOCKED",
  8: "SQLITE_READONLY",
  9: "SQLITE_INTERRUPT",
  10: "SQLITE_IOERR",
  11: "SQLITE_CORRUPT",
  13: "SQLITE_FULL",
  18: "SQLITE_TOOBIG",
  19: "SQLITE_CONSTRAINT",
  20: "SQLITE_MISMATCH",
  21: "SQLITE_MISUSE",
  23: "SQLITE_AUTH",
  25: "SQLITE_RANGE",
};
const EXTENDED_CODES: Readonly<Record<number, string>> = {
  275: "SQLITE_CONSTRAINT_CHECK",
  787: "SQLITE_CONSTRAINT_FOREIGNKEY",
  1299: "SQLITE_CONSTRAINT_NOTNULL",
  1555: "SQLITE_CONSTRAINT_PRIMARYKEY",
  1811: "SQLITE_CONSTRAINT_TRIGGER",
  2067: "SQLITE_CONSTRAINT_UNIQUE",
  2579: "SQLITE_CONSTRAINT_ROWID",
  3091: "SQLITE_CONSTRAINT_DATATYPE",
};
/** SQLite's documented name for an extended result code. */
export const sqliteResultCodeName = (code: number): string =>
  EXTENDED_CODES[code] ?? PRIMARY_CODES[code & 0xff] ?? `SQLite code ${code}`;

const REASONS: Readonly<
  Record<SqliteMigrationFailureReason, readonly [string, string]>
> = {
  "missing-table": [
    "it refers to a table that does not exist at that point",
    "Check the table name, and that the baseline or an earlier migration creates it; candidates run in filename order.",
  ],
  "missing-column": [
    "it refers to a column that does not exist at that point",
    "Check the column name, and that the baseline or an earlier migration adds it.",
  ],
  "missing-index": [
    "it refers to an index that does not exist",
    "Check the index name, and that the baseline or an earlier migration creates it.",
  ],
  syntax: [
    "SQLite could not parse it",
    "Check the statement against SQLite's SQL dialect; syntax from other databases is not accepted.",
  ],
  "already-exists": [
    "it creates something that already exists",
    "Check whether the baseline or an earlier migration already creates it.",
  ],
  "duplicate-column": [
    "it adds a column that already exists",
    "Check whether the baseline or an earlier migration already adds it.",
  ],
  "alter-limitation": [
    "SQLite's ALTER TABLE cannot make this change",
    "Rebuild the table instead: create the new table, copy the rows, drop the old table and rename the new one.",
  ],
  "not-allowed": [
    "Rehearsal does not run this kind of statement",
    "Migrations may change only the main database. They cannot attach other databases, load extensions, create temporary objects or edit Rehearsal's history table.",
  ],
  constraint: [
    "rows do not satisfy a constraint",
    "Check existing rows and the values the migration writes against the constraint; transform incompatible rows first.",
  ],
  "size-limit": [
    "the database grew past `sqlite.maximumBytes`",
    "Raise `sqlite.maximumBytes` if this growth is expected, or reduce what the migration writes.",
  ],
  "type-mismatch": [
    "a value does not match its column's type",
    "Check the values the statement writes against the column types.",
  ],
  "section-statements": [
    "a section between `--> statement-breakpoint` lines holds more than one statement, or none, and Drizzle sends each section to SQLite as one statement",
    "Put each statement in a section of its own, separated by `--> statement-breakpoint` lines, as drizzle-kit generate writes them.",
  ],
  "foreign-key-check": [
    "once the file had run, a row referred to a row that does not exist, which Drizzle's libsql migrator would not check because it applies migrations with foreign keys off",
    "Update or delete the rows that refer to missing rows in the same migration, before or after the change that leaves them behind.",
  ],
  "foreign-key-enforced": [
    "it breaks a foreign key. Foreign keys stay on while Drizzle's better-sqlite3 migrator runs, and SQLite ignores the `PRAGMA foreign_keys=OFF` drizzle-kit writes because the migrations run in one transaction",
    "With foreign keys on, SQLite refuses to drop a table while rows in another table refer to its rows, which is how drizzle-kit rebuilds a table. Apply the migrations with foreign keys off instead: run `PRAGMA foreign_keys=OFF` before `migrate()` in your own code, or install `@libsql/client`, which `drizzle-kit migrate` then uses. Then remove `driver` from `sqlite.migrationFormat` so the rehearsal runs them the same way. Or change the migration so that no statement leaves a row referring to a missing one.",
  ],
  "foreign-key-commit": [
    "after it, SQLite refused to commit the run because it had counted a broken deferred foreign key. Foreign keys stay on while Drizzle's better-sqlite3 migrator runs, and SQLite does not say which statement broke the key, so this is the last file of the run",
    "Look in this run's migrations for a statement that removes rows other rows refer to through a `DEFERRABLE INITIALLY DEFERRED` foreign key. Dropping the table they refer to counts, even when the migration renames a new table into its place before the commit. To rebuild such a table, apply the migrations with foreign keys off and remove `driver` from `sqlite.migrationFormat`.",
  ],
  other: [
    "SQLite reported an error",
    "Run the statement against a copy of the database to see SQLite's own message; Rehearsal does not print it because it can contain values.",
  ],
};

const rerun =
  "Then rehearse again with `npx @rehearsal-db/core run`; it restores the baseline first.";

/** A failed migration statement, named by file, position, SQLite code and fixed reason. */
export const sqliteMigrationError = (
  failure: {
    readonly filename: string;
    readonly sha256: string;
    readonly statement: number;
    readonly line: number;
    readonly errorCode: number;
    readonly reason: SqliteMigrationFailureReason;
  },
  {
    expected = "every statement in the candidate migrations runs",
    refused = "The run's migrations were rolled back together, so none of them was recorded. SQL text and values are not shown.",
    next = rerun,
  }: { expected?: string; refused?: string; next?: string } = {},
): RehearsalError => {
  const { filename, sha256, statement, line, reason } = failure;
  const resultCode = sqliteResultCodeName(failure.errorCode);
  const [summary, advice] = REASONS[reason];
  return new RehearsalError({
    category: "migration_candidate_failure",
    code: "SQLITE_MIGRATION_FAILED",
    message: `Migration ${filename} failed at statement ${statement} (line ${line}): ${summary}.`,
    expected,
    actual: `statement ${statement} on line ${line} of ${filename}: ${resultCode}`,
    context: {
      migration: { filename, sha256, statement, line, resultCode, reason },
    },
    refused,
    suggestions: [advice, `Fix ${filename}. ${next}`],
  });
};

const migrationFailure = (output: string): RehearsalError | undefined => {
  const match = MIGRATION.exec(output);
  const reason = match?.[6] as SqliteMigrationFailureReason | undefined;
  if (
    !match ||
    !reason ||
    !(SQLITE_MIGRATION_FAILURE_REASONS as readonly string[]).includes(reason)
  )
    return undefined;
  const [, filename, sha256, statement, line, code] = match;
  return sqliteMigrationError({
    filename: filename!,
    sha256: sha256!,
    statement: Number(statement),
    line: Number(line),
    errorCode: Number(code),
    reason,
  });
};

/**
 * Why a sandbox cannot be used as it is: it does not exist yet, was built from other
 * inputs, or did not finish its last change. Undefined for any other code.
 */
export const sqliteSandboxRefusal = (
  code: unknown,
): RehearsalError | undefined => {
  if (code === "SQLITE_SANDBOX_MISSING")
    return new RehearsalError({
      category: "runtime_dependency_failure",
      code,
      message:
        "No SQLite sandbox exists yet. Rehearsal creates it from the baseline the first time you run or reset.",
      refused: "Nothing was changed.",
      suggestions: [
        "Rehearse the pending migrations with `npx @rehearsal-db/core run`, or restore the baseline alone with `npx @rehearsal-db/core reset`.",
      ],
    });
  if (code === "SQLITE_SANDBOX_STALE")
    return new RehearsalError({
      category: "migration_verification_failure",
      code,
      message:
        "The SQLite sandbox was built from an earlier configuration, baseline or migration set, so Rehearsal will not use it as it is.",
      refused: "The sandbox and the source database were left as they are.",
      suggestions: [
        "Rehearse again with `npx @rehearsal-db/core run`, which rebuilds the sandbox from the current baseline first, or rebuild it alone with `npx @rehearsal-db/core reset`.",
      ],
    });
  if (code === "SQLITE_RUNTIME_DIRTY")
    return new RehearsalError({
      category: "migration_verification_failure",
      code,
      message:
        "The SQLite sandbox did not finish its last change, such as a failed migration, so Rehearsal will not use it as it is.",
      refused: "The sandbox and the source database were left as they are.",
      suggestions: [
        "Rehearse again with `npx @rehearsal-db/core run`, which restores the baseline first, or restore it alone with `npx @rehearsal-db/core reset`.",
      ],
    });
  return undefined;
};

/** An error for SQLite manager output, or undefined when it is not a SQLite failure. */
export const sqliteManagerFailure = (
  output: string,
  { sourceDatabase }: { readonly sourceDatabase?: string | undefined } = {},
): RehearsalError | undefined => {
  const code = CODE.exec(output)?.[1];
  if (!code) return undefined;
  // status and verify read the baseline in the manager, not in this process.
  if (code === "SQLITE_BASELINE_MISSING")
    return missingSqliteBaseline(sourceDatabase);
  if (code === "SQLITE_MIGRATION_FAILED") {
    const failure = migrationFailure(output);
    if (failure) return failure;
  }
  const sandbox = sqliteSandboxRefusal(code);
  if (sandbox) return sandbox;
  return new RehearsalError({
    category:
      code === "SQLITE_BACKEND_UNAVAILABLE"
        ? "runtime_dependency_failure"
        : [
              "SQLITE_OWNERSHIP_UNPROVEN",
              "SQLITE_WORKER_CLEANUP_UNCONFIRMED",
            ].includes(code)
          ? "unsafe_environment"
          : "migration_verification_failure",
    code,
    message:
      "The SQLite operation refused or failed; private details were withheld.",
    refused:
      "The source, unproven files, and any necessary recovery evidence were preserved.",
    suggestions: [
      code === "SQLITE_WORKER_CLEANUP_UNCONFIRMED"
        ? "Worker closure was not confirmed. Preserve recovery and establish that the owned worker has exited before reviewing reset or discard."
        : "Inspect the exact SQLite runtime and retained evidence. Dirty migration state requires a reviewed reset.",
    ],
  });
};

/** A `baseline draft` migration failure, explained like a rehearsal migration failure. */
export const explainSqliteDraftFailure = (error: unknown): unknown =>
  error instanceof SqliteWorkerFailure &&
  error.refusal?.sqliteWorkerFailure === "migration"
    ? sqliteMigrationError(error.refusal, {
        expected:
          "every migration through --through runs on a new, empty database",
        refused: "Rehearsal wrote no file. SQL text and values are not shown.",
        next: "Then run baseline draft again.",
      })
    : error;
