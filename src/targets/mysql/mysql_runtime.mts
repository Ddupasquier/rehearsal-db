/**
 * Purpose: The MySQL and MariaDB driver's pure steps and private files: the restore plan a
 * baseline and its policy describe, the history check after migrations, the dirty
 * migration receipt, the baseline's own migration files, and the application's
 * connection variables. Docker and SQL stay in the driver.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { BaselineManifest } from "../../baseline/artifact.mjs";
import type { RuntimeSanitizationPolicy } from "../../baseline/sanitization_policy.mjs";
import type { AnyMigrationFileEntry } from "../../runtime/migrations/migration_identity.mjs";
import {
  MYSQL_MIGRATION_FILENAME,
  MYSQL_PLAIN_SQL_FILE,
  mysqlHistoryTable,
} from "./mysql_plain_sql.mjs";
import { MYSQL_ENGINE } from "./mysql_server.mjs";
import type { MysqlEngine } from "./mysql_server.mjs";
import {
  mysqlToolHistoryTable,
  type MysqlToolHistoryFile,
  type MysqlToolKind,
} from "./mysql_tool_history.mjs";
import {
  migrationFailureDiagnostic,
  renderMigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";
import {
  isMigrationFailureFilename,
  migrationFailureFrames,
  providerErrorDetailRequested,
} from "../../runtime/migrations/migration_failure_location.mjs";
import { renderMigrationTimeBudgetStop } from "../../runtime/migrations/migration_time_budget.mjs";
import type {
  MysqlDirtyReceipts,
  MysqlMigrationFile,
  MysqlPlainSqlOutcome,
} from "./mysql_plain_sql.mjs";
import type { MysqlRestorePlan } from "./mysql_restore.mjs";

export const MYSQL_HISTORY_TABLE = mysqlHistoryTable("mysql");

/** Rows to restore: every table and column the policy keeps or replaces. */
export const mysqlRestorePlanFromPolicy = ({
  policy,
  baseline,
  engine = MYSQL_ENGINE,
  tool = null,
  ledgerTables,
}: {
  policy: RuntimeSanitizationPolicy;
  baseline: BaselineManifest;
  engine?: MysqlEngine;
  /** The tool whose history table the replay wrote; its rows are never restored. */
  tool?: MysqlToolKind | null;
  /**
   * The tables a tool that runs its own migrations keeps its ledger in. Rehearsal
   * writes no history table of its own beside them.
   */
  ledgerTables?: readonly string[];
}): MysqlRestorePlan => ({
  ownTables: ledgerTables ?? [
    mysqlHistoryTable(engine.id),
    ...(tool === null ? [] : [mysqlToolHistoryTable(tool)]),
  ],
  tables: policy.tables.map((table) => {
    if ((table.schema ?? "public") !== "public")
      throw new Error(
        `The privacy policy names schema ${table.schema}; a ${engine.label} baseline has none.`,
      );
    // An excluded table still exists after the replay; it is restored empty.
    if (table.sourceRows === "EXCLUDE")
      return { name: table.name, columns: [], rows: 0 };
    const rows = baseline.tableCounts[table.name];
    if (rows === undefined)
      throw new Error(
        `The baseline doesn't count rows for ${table.name}; recreate it.`,
      );
    return {
      name: table.name,
      columns: table.columns
        .filter(
          (column) =>
            column.action !== "EXCLUDE" && column.generated !== "ALWAYS",
        )
        .map((column) => column.name),
      rows,
    };
  }),
});

/**
 * The baseline's records, one NDJSON line at a time. The file opens only when
 * iteration starts: readline begins reading at once, and lines it emits before a
 * consumer is attached are lost, which would leave the restore waiting forever.
 */
export async function* readMysqlBaselineRecords(
  dataPath: string,
): AsyncGenerator<string> {
  const lines = createInterface({
    input: createReadStream(dataPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) yield line;
  } finally {
    lines.close();
  }
}

const sha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

/**
 * Each baseline file's version: its source history entry, in order, whose name the
 * file must end with. Prisma folders and Drizzle tags don't hold the version in a
 * form Rehearsal parses, so the history is the record.
 */
const baselineVersions = (
  baseline: BaselineManifest,
  filenames: readonly string[],
): readonly string[] => {
  const history = baseline.sourceMigrationHistory;
  if (history === undefined)
    return filenames.map((filename) => {
      const match = MYSQL_PLAIN_SQL_FILE.exec(filename);
      if (!match)
        throw new Error(
          `The baseline's migration ${filename} has no version; recreate the baseline.`,
        );
      return match[1]!;
    });
  if (history.length !== filenames.length)
    throw new Error(
      "The baseline's migration history and files differ; recreate the baseline.",
    );
  return filenames.map((filename, index) => {
    const entry = history[index]!;
    if (!filename.endsWith(`${entry.name}.sql`))
      throw new Error(
        `The baseline's migration ${filename} doesn't match its history entry; recreate the baseline.`,
      );
    return entry.version;
  });
};

/** The baseline's files in apply order, with the version and digest each was recorded with. */
export const mysqlBaselineHistoryFiles = (
  baseline: BaselineManifest,
): readonly MysqlToolHistoryFile[] => {
  const filenames = Object.keys(baseline.migrations).sort();
  const versions = baselineVersions(baseline, filenames);
  return filenames.map((filename, index) => ({
    filename,
    version: versions[index]!,
    sha256: baseline.migrations[filename]!.sha256,
  }));
};

/** A reviewed candidate as a history entry. MySQL and MariaDB read SQL files only. */
export const mysqlCandidateHistoryFile = (
  entry: AnyMigrationFileEntry,
): MysqlToolHistoryFile => {
  if (!("version" in entry) || typeof entry.version !== "string")
    throw new Error(`Migration ${entry.filename} isn't a SQL file migration.`);
  return {
    filename: entry.filename,
    version: entry.version,
    sha256: entry.fileSha256,
  };
};

/** The baseline's copied migration files, checked against its manifest. */
export const readMysqlBaselineMigrations = async ({
  migrationsDirectory,
  baseline,
}: {
  migrationsDirectory: string;
  baseline: BaselineManifest;
}): Promise<MysqlMigrationFile[]> => {
  const expected = Object.keys(baseline.migrations).sort();
  const present = (await readdir(migrationsDirectory)).sort();
  if (present.join("\n") !== expected.join("\n"))
    throw new Error("The baseline's migration files differ from its manifest.");
  const versions = baselineVersions(baseline, expected);
  return Promise.all(
    expected.map(async (filename, index) => {
      const bytes = await readFile(join(migrationsDirectory, filename));
      if (sha256(bytes) !== baseline.migrations[filename]!.sha256)
        throw new Error(
          `The baseline's migration ${filename} changed after the baseline was made.`,
        );
      return {
        filename,
        version: versions[index]!,
        sql: bytes.toString("utf8"),
        sha256: sha256(bytes),
      };
    }),
  );
};

/** A project migration file as the apply loop takes it; Prisma's SQL is in its folder. */
export const readMysqlCandidate = async (
  directory: string,
  entry: AnyMigrationFileEntry,
): Promise<MysqlMigrationFile> => {
  const { version } = mysqlCandidateHistoryFile(entry);
  const source = "source" in entry ? entry.source : undefined;
  const bytes = await readFile(join(directory, source ?? entry.filename));
  if (sha256(bytes) !== entry.fileSha256)
    throw new Error(
      `Migration ${entry.filename} changed after it was reviewed; run candidates again.`,
    );
  return {
    filename: entry.filename,
    version,
    sql: bytes.toString("utf8"),
    sha256: entry.fileSha256,
  };
};

export const mysqlHistorySql = (engine: MysqlEngine = MYSQL_ENGINE) =>
  `SELECT \`filename\`, \`sha256\` FROM \`${mysqlHistoryTable(engine.id)}\` ORDER BY \`version\`;`;

export const MYSQL_HISTORY_SQL = mysqlHistorySql(MYSQL_ENGINE);

/**
 * The applied history must be the baseline's files, then a prefix of the
 * candidates, each with the same digest. Returns how many candidates it holds.
 */
export const checkMysqlHistory = ({
  lines,
  baselineFiles,
  candidates,
  engine = MYSQL_ENGINE,
}: {
  lines: readonly string[];
  baselineFiles: readonly { filename: string; sha256: string }[];
  candidates: readonly { filename: string; fileSha256: string }[];
  engine?: MysqlEngine;
}): number => {
  const expected = [
    ...baselineFiles.map(({ filename, sha256 }) => `${filename}\t${sha256}`),
    ...candidates.map(
      ({ filename, fileSha256 }) => `${filename}\t${fileSha256}`,
    ),
  ];
  const applied = lines.filter((line) => line !== "");
  if (
    applied.length < baselineFiles.length ||
    applied.length > expected.length ||
    applied.some((line, index) => line !== expected[index])
  )
    throw new Error(
      `The ${engine.label} sandbox's migration history differs from the baseline and the reviewed candidates; reset recreates it.`,
    );
  return applied.length - baselineFiles.length;
};

/** One owner-only file naming the migration a run started and hasn't finished. */
export const createMysqlDirtyReceipts = (
  path: string,
  engine: MysqlEngine = MYSQL_ENGINE,
): MysqlDirtyReceipts => ({
  read: async () => {
    try {
      const value = JSON.parse(await readFile(path, "utf8"));
      return typeof value?.filename === "string" &&
        MYSQL_MIGRATION_FILENAME.test(value.filename)
        ? value.filename
        : "an unreadable receipt";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return "an unreadable receipt";
    }
  },
  write: async (filename) => {
    await writeFile(
      path,
      `${JSON.stringify({ formatVersion: 1, target: engine.id, filename })}\n`,
      { mode: 0o600 },
    );
  },
  clear: async () => {
    await rm(path, { force: true });
  },
});

export const mysqlDirtyReceiptExists = async (path: string) =>
  lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );

/**
 * The variables the application reads; the password is hex, so it needs no escaping.
 * MariaDB applications connect through MySQL drivers, so both engines use the same
 * `mysql://` URL and `MYSQL_*` names.
 */
export const mysqlApplicationEnvironment = ({
  baselineGenerationId,
  port,
  database,
  user,
  password,
}: {
  baselineGenerationId: string;
  port: number;
  database: string;
  user: string;
  password: string;
}): Readonly<Record<string, string>> => {
  if (!/^[a-f0-9]{48}$/u.test(password))
    throw new Error("The application password is invalid.");
  return Object.freeze({
    REHEARSAL_RUNTIME_ENVIRONMENT: "rehearsal",
    REHEARSAL_BASELINE_ID: baselineGenerationId,
    DATABASE_URL: `mysql://${user}:${password}@127.0.0.1:${port}/${database}`,
    MYSQL_HOST: "127.0.0.1",
    MYSQL_PORT: String(port),
    MYSQL_DATABASE: database,
    MYSQL_USER: user,
    MYSQL_PASSWORD: password,
  });
};

/**
 * A failed file in the fixed form the CLI reads for every container target: the
 * withheld-output header, the SQLSTATE guidance and the file's location, then what
 * the engine's implicit DDL commits leave behind. SQL and the client's output stay out.
 * MariaDB's SQLSTATEs and error lines are MySQL's, so its diagnostic is MySQL's too.
 */
export const mysqlMigrationFailureMessage = (
  outcome: Extract<MysqlPlainSqlOutcome, { status: "failed" }>,
  kind: "baseline" | "candidate",
  engine: MysqlEngine = MYSQL_ENGINE,
): string =>
  [
    `The ${kind === "candidate" ? "confirmed candidate" : "baseline"} ${engine.label} migration failed (exit ${Number.isInteger(outcome.exit) ? outcome.exit : "unknown"}; stderr ${outcome.stderrBytes} bytes). SQL and provider output are withheld.`,
    renderMigrationFailureDiagnostic(
      migrationFailureDiagnostic({
        provider: "mysql",
        sqlState: outcome.error.sqlState,
      }),
    ),
    ...migrationFailureFrames({
      location: isMigrationFailureFilename(outcome.filename)
        ? {
            schemaVersion: 1,
            filename: outcome.filename,
            statement: null,
            line: outcome.error.line,
          }
        : undefined,
      // The CLI keeps this frame private and prints it only with --debug.
      providerError:
        providerErrorDetailRequested() && outcome.providerError
          ? outcome.providerError
          : undefined,
    }),
    kind === "baseline"
      ? `${engine.label} error ${outcome.error.errorCode ?? "unknown"}: the baseline can't be replayed, so the sandbox was removed.`
      : `${engine.label} error ${outcome.error.errorCode ?? "unknown"}: ${engine.label} keeps each statement that ran before the error, so the sandbox now holds part of ${outcome.filename}. Further migrations are refused until rehearsal reset recreates the sandbox from the baseline.`,
  ].join("\n");

/**
 * A file stopped at its time budget, in the fixed form the CLI reads: the line that
 * names the budget and the file's location, then what the sandbox holds. There is no
 * database error to report, and the server may still finish the statement it was sent.
 */
export const mysqlMigrationBudgetMessage = (
  outcome: Extract<MysqlPlainSqlOutcome, { status: "stopped" }>,
  kind: "baseline" | "candidate",
  engine: MysqlEngine = MYSQL_ENGINE,
): string =>
  [
    renderMigrationTimeBudgetStop({
      kind,
      engine: engine.label,
      budgetMilliseconds: outcome.budgetMilliseconds,
    }),
    ...migrationFailureFrames({
      location: isMigrationFailureFilename(outcome.filename)
        ? {
            schemaVersion: 1,
            filename: outcome.filename,
            statement: null,
            line: null,
          }
        : undefined,
      providerError: undefined,
    }),
    kind === "baseline"
      ? "The baseline can't be replayed, so the sandbox was removed."
      : `${engine.label} keeps each statement that ran before the file was stopped, so the sandbox may hold part of ${outcome.filename}. Further migrations are refused until rehearsal reset recreates the sandbox from the baseline.`,
  ].join("\n");
