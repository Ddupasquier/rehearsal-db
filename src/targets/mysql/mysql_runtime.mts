/**
 * Purpose: The MySQL driver's pure steps and private files: the restore plan a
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
import { MYSQL_PLAIN_SQL_FILE } from "./mysql_plain_sql.mjs";
import {
  migrationFailureDiagnostic,
  renderMigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";
import {
  isMigrationFailureFilename,
  migrationFailureFrames,
  providerErrorDetailRequested,
} from "../../runtime/migrations/migration_failure_location.mjs";
import type {
  MysqlDirtyReceipts,
  MysqlMigrationFile,
  MysqlPlainSqlOutcome,
} from "./mysql_plain_sql.mjs";
import type { MysqlRestorePlan } from "./mysql_restore.mjs";

export const MYSQL_HISTORY_TABLE = "_rehearsal_mysql_history";

/** Rows to restore: every table and column the policy keeps or replaces. */
export const mysqlRestorePlanFromPolicy = ({
  policy,
  baseline,
}: {
  policy: RuntimeSanitizationPolicy;
  baseline: BaselineManifest;
}): MysqlRestorePlan => ({
  ownTables: [MYSQL_HISTORY_TABLE],
  tables: policy.tables.map((table) => {
    if ((table.schema ?? "public") !== "public")
      throw new Error(
        `The privacy policy names schema ${table.schema}; a MySQL baseline has none.`,
      );
    // An excluded table still exists after the replay; it is restored empty.
    if (table.sourceRows === "EXCLUDE")
      return { name: table.name, columns: [], rows: 0 };
    const rows = baseline.tableCounts[table.name];
    if (rows === undefined)
      throw new Error(
        `The MySQL baseline doesn't count rows for ${table.name}; recreate it.`,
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
    throw new Error(
      "The MySQL baseline's migration files differ from its manifest.",
    );
  return Promise.all(
    expected.map(async (filename) => {
      const bytes = await readFile(join(migrationsDirectory, filename));
      if (sha256(bytes) !== baseline.migrations[filename]!.sha256)
        throw new Error(
          `The MySQL baseline's migration ${filename} changed after the baseline was made.`,
        );
      return { filename, sql: bytes.toString("utf8"), sha256: sha256(bytes) };
    }),
  );
};

/** A project migration file as the apply loop takes it. */
export const readMysqlCandidate = async (
  directory: string,
  entry: AnyMigrationFileEntry,
): Promise<MysqlMigrationFile> => {
  const bytes = await readFile(join(directory, entry.filename));
  if (sha256(bytes) !== entry.fileSha256)
    throw new Error(
      `Migration ${entry.filename} changed after it was reviewed; run candidates again.`,
    );
  return {
    filename: entry.filename,
    sql: bytes.toString("utf8"),
    sha256: entry.fileSha256,
  };
};

export const MYSQL_HISTORY_SQL = `SELECT \`filename\`, \`sha256\` FROM \`${MYSQL_HISTORY_TABLE}\` ORDER BY \`version\`;`;

/**
 * The applied history must be the baseline's files, then a prefix of the
 * candidates, each with the same digest. Returns how many candidates it holds.
 */
export const checkMysqlHistory = ({
  lines,
  baselineFiles,
  candidates,
}: {
  lines: readonly string[];
  baselineFiles: readonly { filename: string; sha256: string }[];
  candidates: readonly { filename: string; fileSha256: string }[];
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
      "The MySQL sandbox's migration history differs from the baseline and the reviewed candidates; reset recreates it.",
    );
  return applied.length - baselineFiles.length;
};

/** One owner-only file naming the migration a run started and hasn't finished. */
export const createMysqlDirtyReceipts = (path: string): MysqlDirtyReceipts => ({
  read: async () => {
    try {
      const value = JSON.parse(await readFile(path, "utf8"));
      return typeof value?.filename === "string" &&
        MYSQL_PLAIN_SQL_FILE.test(value.filename)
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
      `${JSON.stringify({ formatVersion: 1, target: "mysql", filename })}\n`,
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

/** The variables the application reads; the password is hex, so it needs no escaping. */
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
    throw new Error("The MySQL application password is invalid.");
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
 * MySQL's implicit DDL commits leave behind. SQL and the client's output stay out.
 */
export const mysqlMigrationFailureMessage = (
  outcome: Extract<MysqlPlainSqlOutcome, { status: "failed" }>,
  kind: "baseline" | "candidate",
): string =>
  [
    `The ${kind === "candidate" ? "confirmed candidate" : "baseline"} MySQL migration failed (exit ${Number.isInteger(outcome.exit) ? outcome.exit : "unknown"}; stderr ${outcome.stderrBytes} bytes). SQL and provider output are withheld.`,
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
      ? `MySQL error ${outcome.error.errorCode ?? "unknown"}: the baseline can't be replayed, so the sandbox was removed.`
      : `MySQL error ${outcome.error.errorCode ?? "unknown"}: MySQL keeps each statement that ran before the error, so the sandbox now holds part of ${outcome.filename}. Further migrations are refused until rehearsal reset recreates the sandbox from the baseline.`,
  ].join("\n");
