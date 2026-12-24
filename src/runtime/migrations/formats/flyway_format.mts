/**
 * Flyway migration folders, read the way Flyway 13.15.0 reads them with its default
 * settings (`ResourceNameParser`, `ChecksumCalculator`, `DbMigrate`,
 * `JdbcTableSchemaHistory` and the PostgreSQL database type). Rehearsal runs
 * versioned SQL migrations named `V<version>__<description>.sql`, sends their
 * statements as Flyway splits them (see `flyway_sql_parser.mts`) and records each
 * success in `flyway_schema_history` with the row Flyway writes.
 */
import { fileURLToPath } from "node:url";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
import type { MigrationFileNaming } from "../migration_history.mjs";
import {
  readPsqlFailureLine,
  readPsqlQueryLine,
} from "../migration_failure_location.mjs";
import {
  FlywayParseError,
  parseFlywayMigration,
  type FlywayParseProblem,
} from "./flyway_sql_parser.mjs";
import { psqlOneQuery } from "./psql_one_query.mjs";

// Rehearsal's history keeps 14-digit versions; Flyway sorts them by value.
const VERSIONED = /^V(\d{14})__(.+)\.sql$/u;
const VERSION = /^\d{14}$/u;
// Flyway's callback events (`api/callback/Event.java`); `<event>.sql` and
// `<event>__<description>.sql` run around Flyway's commands, not as migrations.
const CALLBACK_EVENTS = new Set(
  "beforeClean afterClean afterCleanError beforeMigrate beforeEachMigrate beforeEachMigrateStatement afterEachMigrateStatement afterEachMigrateStatementError afterEachMigrate afterEachMigrateError beforeRepeatables afterVersioned afterMigrateApplied afterMigrate afterMigrateError beforeUndo beforeEachUndo beforeEachUndoStatement afterEachUndoStatement afterEachUndoStatementError afterEachUndo afterEachUndoError afterUndo afterUndoError beforeValidate afterValidate afterValidateError beforeBaseline afterBaseline afterBaselineError beforeRepair afterRepair afterRepairError beforeInfo afterInfo afterInfoError afterMigrateOperationFinish afterInfoOperationFinish afterCleanOperationFinish afterValidateOperationFinish afterUndoOperationFinish afterRepairOperationFinish afterBaselineOperationFinish afterReportGenerated createSchema beforeCreateSchema beforeConnect afterConnect".split(
    " ",
  ),
);
// ScriptMigrationResolver's file types, which Flyway runs as script migrations.
const SCRIPT = /\.(cmd|bat|ps1|py|sh|bash)$/iu;

const refusal = (
  directory: URL,
  filename: string,
  problem: string,
  expected = "VYYYYMMDDHHMMSS__description.sql",
) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "FLYWAY_MIGRATION_UNREADABLE",
    message: `The Flyway folder ${fileURLToPath(directory)} has ${JSON.stringify(filename)}, which ${problem}.`,
    expected,
    actual: filename,
    refused: "No migration SQL was started.",
    suggestions: [
      "Name each migration as a versioned Flyway migration with a 14-digit timestamp version, for example V20260101000000__create_widgets.sql.",
      "Move files that are not versioned SQL migrations out of the migration folder.",
    ],
  });

const parse = (filename: string, directory: URL) => {
  if (filename.endsWith(".sql.conf"))
    throw refusal(
      directory,
      filename,
      "is a Flyway script configuration file; Rehearsal does not apply per-script settings yet",
    );
  // Callbacks may be SQL or scripts: `<event>.sql`, `<event>__<description>.sh`.
  const event = filename
    .replace(/\.sql$/u, "")
    .replace(SCRIPT, "")
    .split("__")[0]!;
  if (CALLBACK_EVENTS.has(event))
    throw refusal(
      directory,
      filename,
      `is a Flyway ${event} callback; Rehearsal does not run callbacks yet`,
    );
  if (SCRIPT.test(filename)) {
    if (/^([VUB]\d|R__)/u.test(filename))
      throw refusal(
        directory,
        filename,
        "Flyway would run as a script migration, but only SQL migrations can be rehearsed",
      );
    return null;
  }
  if (filename.startsWith("R__"))
    throw refusal(
      directory,
      filename,
      "is a Flyway repeatable migration; Rehearsal refuses repeatable migrations for now",
    );
  if (/^U\d/u.test(filename))
    throw refusal(
      directory,
      filename,
      "is a Flyway undo migration; Rehearsal refuses undo migrations for now",
    );
  if (/^B\d/u.test(filename))
    throw refusal(
      directory,
      filename,
      "is a Flyway baseline migration; Rehearsal refuses baseline migrations for now",
    );
  const match = VERSIONED.exec(filename);
  if (match) return { version: match[1]!, name: match[2]! };
  if (/^V[^_]*\.sql$|^V.*__/u.test(filename))
    throw refusal(
      directory,
      filename,
      "has a version that is not 14 digits or has no description; Rehearsal reads only timestamp versions with a description so far",
    );
  throw refusal(
    directory,
    filename,
    "Flyway would skip because it is not named V<version>__<description>.sql",
  );
};

export const FLYWAY_NAMING: MigrationFileNaming = Object.freeze({
  lists: (filename: string) =>
    filename.endsWith(".sql") ||
    filename.endsWith(".sql.conf") ||
    SCRIPT.test(filename),
  parse,
  // Flyway refuses two migrations with one version.
  check: (filenames: readonly string[], directory: URL) => {
    const seen = new Map<string, string>();
    for (const filename of filenames) {
      const match = VERSIONED.exec(filename);
      if (!match) continue;
      if (seen.has(match[1]!))
        throw refusal(
          directory,
          filename,
          `has the same version as ${JSON.stringify(seen.get(match[1]!))}`,
        );
      seen.set(match[1]!, filename);
    }
  },
  // Flyway reads migrations in subfolders too; Rehearsal reads one folder.
  subfolder: (name: string, directory: URL) => {
    throw refusal(
      directory,
      name,
      "is a subfolder; Flyway would also read migrations in it, but Rehearsal reads only the migration folder itself",
      "Migration files directly in the migration folder, with no subfolders",
    );
  },
});

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/**
 * Flyway's checksum: CRC-32 over each line's UTF-8 bytes, without line endings and
 * without a leading byte order mark, as a signed 32-bit integer.
 */
export const flywayChecksum = (text: string): number => {
  const lines = text.split(/\r\n|\r|\n/u);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > 0 && lines[0]!.startsWith("\ufeff"))
    lines[0] = lines[0]!.slice(1);
  let crc = 0xffffffff;
  for (const line of lines)
    for (const byte of Buffer.from(line, "utf8"))
      crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) | 0;
};

/** Flyway's history table, created in the current schema as Flyway creates it. */
export const FLYWAY_HISTORY_TABLE_SQL = `do $rehearsal$ begin
if to_regclass(format('%I.flyway_schema_history', current_schema())) is null then
create table flyway_schema_history (installed_rank integer not null, version varchar(50), description varchar(200) not null, type varchar(20) not null, script varchar(1000) not null, checksum integer, installed_by varchar(100) not null, installed_on timestamp not null default now(), execution_time integer not null, success boolean not null);
alter table flyway_schema_history add constraint flyway_schema_history_pk primary key (installed_rank);
create index flyway_schema_history_s_idx on flyway_schema_history (success);
end if; end $rehearsal$;`;

/** Each history row, in installed order, as `version:script:checksum:success`. */
export const FLYWAY_HISTORY_SQL =
  "select coalesce(string_agg(concat_ws(':', coalesce(version, ''), script, coalesce(checksum::text, ''), success::text), ',' order by installed_rank), '') from flyway_schema_history;";

/** The rows Flyway would hold after these migrations, as FLYWAY_HISTORY_SQL reads them. */
export const flywayHistoryRows = (
  migrations: readonly {
    version: string;
    filename: string;
    text: string;
  }[],
) =>
  migrations
    .map(
      ({ version, filename, text }) =>
        `${version}:${filename}:${flywayChecksum(text)}:true`,
    )
    .join(",");

const PROBLEM_TEXT: Record<FlywayParseProblem, string> = {
  copy_from_stdin:
    "has a COPY ... FROM STDIN statement, whose inline data Rehearsal can't send yet",
  incomplete_statement:
    "ends inside a BEGIN ATOMIC body, which Flyway refuses as an incomplete statement",
  mixed_transactions:
    "mixes statements that must run outside a transaction with ones that run inside one, which Flyway refuses by default",
};

export class FlywayFormatError extends Error {
  constructor(
    readonly problem: FlywayParseProblem | "placeholder" | "transactional_lock",
    readonly line: number,
  ) {
    super(problem);
    this.name = "FlywayFormatError";
  }
}

const SUGGESTIONS: Partial<Record<FlywayFormatError["problem"], string[]>> = {
  mixed_transactions: [
    "Put statements such as CREATE INDEX CONCURRENTLY in a migration of their own, as Flyway requires.",
  ],
  transactional_lock: [
    'Set flyway.postgresql.transactional.lock=false in the project\'s Flyway configuration, as Flyway advises for statements such as CREATE INDEX CONCURRENTLY, and set "transactionalLock": false in config.postgresql.migrationFormat so Rehearsal checks migrations under the same setting.',
    "Or deploy the change without this statement.",
  ],
};

/** Name the file, the line and Flyway's rule; never the SQL. */
export const flywayFormatRefusal = (
  filename: string,
  error: FlywayFormatError,
) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code:
      error.problem === "transactional_lock"
        ? "FLYWAY_TRANSACTIONAL_LOCK_WAIT"
        : "FLYWAY_MIGRATION_UNREADABLE",
    message: `The Flyway migration ${filename} ${
      error.problem === "placeholder"
        ? "uses a ${...} placeholder, which Flyway replaces before running; Rehearsal does not replace placeholders yet"
        : error.problem === "transactional_lock"
          ? "runs outside a transaction, and with Flyway's default postgresql.transactional.lock=true this statement waits forever for the transaction in which Flyway holds its lock, so Flyway would hang"
          : PROBLEM_TEXT[error.problem]
    } (line ${error.line}).`,
    refused: "No migration SQL was started.",
    suggestions: SUGGESTIONS[error.problem] ?? [
      "Rehearse this migration without the statement, or rehearse it with Flyway itself.",
    ],
  });

/** Parse a migration as Flyway would, refusing what Rehearsal can't run like it. */
export const readFlywayMigration = (text: string) => {
  const placeholder = text.indexOf("${");
  if (placeholder >= 0)
    throw new FlywayFormatError(
      "placeholder",
      text.slice(0, placeholder).split("\n").length,
    );
  try {
    return parseFlywayMigration(text);
  } catch (error) {
    if (error instanceof FlywayParseError)
      throw new FlywayFormatError(error.problem, error.line);
    throw error;
  }
};

/** Parse every file before any database work begins. */
export const assertFlywayMigrations = (
  files: readonly { filename: string; text: string }[],
) => {
  for (const file of files)
    try {
      readFlywayMigration(file.text);
    } catch (error) {
      if (error instanceof FlywayFormatError)
        throw flywayFormatRefusal(file.filename, error);
      throw error;
    }
};

/**
 * Refuse a candidate Flyway would hang on under its default transactional lock.
 * Only candidates count: Flyway never runs an applied migration again.
 */
export const assertFlywayCandidateFinishes = (
  filename: string,
  text: string,
) => {
  try {
    const { lockWaitLine } = readFlywayMigration(text);
    if (lockWaitLine !== null)
      throw new FlywayFormatError("transactional_lock", lockWaitLine);
  } catch (error) {
    if (error instanceof FlywayFormatError)
      throw flywayFormatRefusal(filename, error);
    throw error;
  }
};

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * The psql script for one migration and how to find a failure's file line. Each
 * statement is sent as its own query, inside one transaction unless Flyway would
 * run the migration outside one. With history, the success row is written as
 * Flyway writes it: in the migration's transaction when there is one, after
 * restoring the starting role, with the elapsed milliseconds. A failure stops psql
 * and writes no row; Flyway would record a failed row for a migration outside a
 * transaction, but a failed rehearsal keeps no database.
 */
export const flywayMigrationScript = ({
  text,
  version,
  name,
  filename,
  recordHistory,
}: {
  text: string;
  version: string;
  name: string;
  filename: string;
  recordHistory: boolean;
}): { script: string; failureLine: (stderr: string) => number | null } => {
  if (!VERSION.test(version))
    throw new Error("A Flyway migration version must be 14 digits.");
  const migration = readFlywayMigration(text);
  const lines: string[] = [];
  // psql names the script line it failed on; each statement has its own.
  const statementLines = new Map<number, number>();
  if (recordHistory)
    lines.push(
      "select current_user as rehearsal_flyway_user, clock_timestamp() as rehearsal_flyway_started \\gset",
    );
  if (migration.transactional) lines.push("begin;");
  for (const statement of migration.statements) {
    lines.push(psqlOneQuery(statement.sql));
    statementLines.set(lines.length, statement.line);
  }
  if (recordHistory)
    lines.push(
      "set role :'rehearsal_flyway_user';",
      `insert into flyway_schema_history (installed_rank, version, description, type, script, checksum, installed_by, execution_time, success) select coalesce(max(installed_rank), 0) + 1, ${literal(version)}, ${literal(name.replaceAll("_", " "))}, 'SQL', ${literal(filename)}, ${flywayChecksum(text)}, :'rehearsal_flyway_user', floor(extract(epoch from clock_timestamp() - :'rehearsal_flyway_started'::timestamptz) * 1000)::integer, true from flyway_schema_history;`,
    );
  if (migration.transactional) lines.push("commit;");
  lines.push("");
  return {
    script: lines.join("\n"),
    failureLine: (stderr) => {
      const scriptLine = readPsqlFailureLine(stderr);
      const start =
        scriptLine === null ? undefined : statementLines.get(scriptLine);
      if (start === undefined) return null;
      // psql's `LINE n:` counts within the statement, which starts on `start`.
      const within = readPsqlQueryLine(stderr);
      return within === null ? start : start + within - 1;
    },
  };
};
