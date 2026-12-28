/**
 * Purpose: Apply plain SQL migration files to a MySQL or MariaDB sandbox, one file at
 * a time, and keep the partial state the server leaves after a failure explicit. Both
 * engines commit each DDL statement on their own, so a failed file can't be rolled back: a
 * dirty receipt is written before each file and cleared only after the file and its
 * history row succeed, and a sandbox with a receipt refuses further migrations until
 * reset recreates it. The SQL client and the receipt store are passed in, so this
 * module starts no process. See docs/architecture.md, "MySQL target".
 */
import { readProviderError } from "../../runtime/migrations/migration_failure_location.mjs";
import type { MigrationProviderError } from "../../runtime/migrations/migration_failure_location.mjs";
import { MYSQL_ENGINE } from "./mysql_server.mjs";
import type { MysqlEngine, MysqlEngineId } from "./mysql_server.mjs";

/** Rehearsal's own history table in the sandbox database, one name per engine. */
export const mysqlHistoryTable = (engine: MysqlEngineId = "mysql") =>
  `_rehearsal_${engine}_history`;

export const mysqlHistoryTableSql = (engine: MysqlEngineId = "mysql") =>
  `CREATE TABLE IF NOT EXISTS \`${mysqlHistoryTable(engine)}\` (\`version\` CHAR(14) NOT NULL PRIMARY KEY, \`filename\` VARCHAR(255) NOT NULL, \`sha256\` CHAR(64) NOT NULL, \`applied_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

export const MYSQL_HISTORY_TABLE_SQL = mysqlHistoryTableSql("mysql");

/** Plain SQL files are named as on SQLite. */
export const MYSQL_PLAIN_SQL_FILE =
  /^([0-9]{14})_([A-Za-z0-9_-]{1,200})\.sql$/u;

export interface MysqlMigrationFile {
  readonly filename: string;
  readonly sql: string;
  readonly sha256: string;
}

/** What the client reported, without its message, which may hold values. */
export interface MysqlClientError {
  readonly errorCode: number | null;
  readonly sqlState: string | null;
  readonly line: number | null;
}

/** Read `ERROR 1064 (42000) at line 3: ...` from the client's standard error. */
export const parseMysqlClientError = (stderr: string): MysqlClientError => {
  const match =
    /^ERROR ([0-9]{1,5}) \(([0-9A-Z]{5})\)(?: at line ([0-9]{1,9}))?/mu.exec(
      stderr,
    );
  return match
    ? {
        errorCode: Number(match[1]),
        sqlState: match[2]!,
        line: match[3] === undefined ? null : Number(match[3]),
      }
    : { errorCode: null, sqlState: null, line: null };
};

export interface MysqlClientResult {
  readonly status: number | null;
  readonly stderr: string;
}

export interface MysqlDirtyReceipts {
  /** The file a run started and hasn't finished, if any. */
  read(): Promise<string | null>;
  write(filename: string): Promise<void>;
  clear(filename: string): Promise<void>;
}

export type MysqlPlainSqlOutcome =
  | { readonly status: "applied"; readonly applied: readonly string[] }
  | {
      readonly status: "failed";
      readonly applied: readonly string[];
      readonly filename: string;
      readonly error: MysqlClientError;
      /** The client's exit status and stderr size; stderr itself is never kept. */
      readonly exit: number | null;
      readonly stderrBytes: number;
      /** The client's first error line, bounded and redacted, for the private frame. */
      readonly providerError: MigrationProviderError | null;
      /** The server kept every statement of the file before the error. */
      readonly partialStateRetained: true;
    };

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** The history row for one file, after the file ran. */
export const mysqlHistoryInsertSql = (
  file: MysqlMigrationFile,
  engine: MysqlEngine = MYSQL_ENGINE,
) => {
  const match = MYSQL_PLAIN_SQL_FILE.exec(file.filename);
  if (!match || !/^[a-f0-9]{64}$/u.test(file.sha256))
    throw new Error(
      `${engine.label} migration file name or digest is invalid.`,
    );
  return `INSERT INTO \`${mysqlHistoryTable(engine.id)}\` (\`version\`, \`filename\`, \`sha256\`) VALUES (${quote(match[1]!)}, ${quote(file.filename)}, ${quote(file.sha256)});`;
};

/**
 * Apply `files` in order. Refuses before any SQL when a dirty receipt is present, and
 * stops at the first file that fails, leaving its receipt.
 */
export const applyMysqlPlainSql = async ({
  files,
  run,
  receipts,
  engine = MYSQL_ENGINE,
}: {
  readonly files: readonly MysqlMigrationFile[];
  readonly run: (sql: string) => Promise<MysqlClientResult>;
  readonly receipts: MysqlDirtyReceipts;
  readonly engine?: MysqlEngine;
}): Promise<MysqlPlainSqlOutcome> => {
  const dirty = await receipts.read();
  if (dirty !== null)
    throw new Error(
      `${engine.label} sandbox has a partly applied migration, ${dirty}; reset recreates it from the baseline.`,
    );
  let previous = "";
  for (const file of files) {
    const match = MYSQL_PLAIN_SQL_FILE.exec(file.filename);
    if (!match || match[1]! <= previous)
      throw new Error(
        `${engine.label} migration files must be named and ordered.`,
      );
    previous = match[1]!;
  }
  const created = await run(mysqlHistoryTableSql(engine.id));
  if (created.status !== 0)
    throw new Error(`${engine.label} history table could not be created.`);
  const applied: string[] = [];
  for (const file of files) {
    await receipts.write(file.filename);
    const result = await run(file.sql);
    if (result.status !== 0)
      return {
        status: "failed",
        applied,
        filename: file.filename,
        error: parseMysqlClientError(result.stderr),
        exit: result.status,
        stderrBytes: Buffer.byteLength(result.stderr),
        providerError:
          readProviderError({ provider: "mysql", stderr: result.stderr }) ??
          null,
        partialStateRetained: true,
      };
    const recorded = await run(mysqlHistoryInsertSql(file, engine));
    if (recorded.status !== 0)
      return {
        status: "failed",
        applied,
        filename: file.filename,
        error: parseMysqlClientError(recorded.stderr),
        exit: recorded.status,
        stderrBytes: Buffer.byteLength(recorded.stderr),
        providerError:
          readProviderError({ provider: "mysql", stderr: recorded.stderr }) ??
          null,
        partialStateRetained: true,
      };
    await receipts.clear(file.filename);
    applied.push(file.filename);
  }
  return { status: "applied", applied };
};
