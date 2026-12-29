/**
 * Purpose: Apply SQL migration files to a MySQL or MariaDB sandbox, one file at a time,
 * and keep the partial state the server leaves after a failure explicit. Plain SQL,
 * Prisma Migrate and Drizzle Kit files are all SQL Rehearsal runs itself; for the two
 * tools it also writes the tool's own history row with its own, in one transaction,
 * and sends each Drizzle section on its own, as drizzle-orm's migrator does. Both
 * engines commit each DDL statement on their own, so a failed file can't be rolled back: a
 * dirty receipt is written before each file and cleared only after the file and its
 * history row succeed, and a sandbox with a receipt refuses further migrations until
 * reset recreates it. A file still running when the client's time budget ends leaves its
 * receipt the same way and is reported as stopped, not as a failed command. The SQL
 * client and the receipt store are passed in, so this module starts no process. See
 * docs/architecture.md, "MySQL target".
 */
import { DRIZZLE_BREAKPOINT } from "../../runtime/migrations/formats/drizzle_sqlite_format.mjs";
import { readProviderError } from "../../runtime/migrations/migration_failure_location.mjs";
import type { MigrationProviderError } from "../../runtime/migrations/migration_failure_location.mjs";
import { MysqlCommandBudgetError } from "./mysql_process.mjs";
import { MYSQL_ENGINE } from "./mysql_server.mjs";
import type { MysqlEngine, MysqlEngineId } from "./mysql_server.mjs";
import {
  mysqlToolHistoryInsertSql,
  mysqlToolHistoryTableSql,
  type MysqlToolKind,
} from "./mysql_tool_history.mjs";

/** Rehearsal's own history table in the sandbox database, one name per engine. */
export const mysqlHistoryTable = (engine: MysqlEngineId = "mysql") =>
  `_rehearsal_${engine}_history`;

export const mysqlHistoryTableSql = (engine: MysqlEngineId = "mysql") =>
  `CREATE TABLE IF NOT EXISTS \`${mysqlHistoryTable(engine)}\` (\`version\` CHAR(14) NOT NULL PRIMARY KEY, \`filename\` VARCHAR(255) NOT NULL, \`sha256\` CHAR(64) NOT NULL, \`applied_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

export const MYSQL_HISTORY_TABLE_SQL = mysqlHistoryTableSql("mysql");

/** Plain SQL files are named as on SQLite. */
export const MYSQL_PLAIN_SQL_FILE =
  /^([0-9]{14})_([A-Za-z0-9_-]{1,200})\.sql$/u;

/**
 * Every name a migration keeps in Rehearsal's history: plain SQL files, a Prisma
 * folder with `.sql` added, or a Drizzle tag with `.sql` added. The longest is a plain
 * name: 14 digits, an underscore and 200 characters.
 */
export const MYSQL_MIGRATION_FILENAME =
  /^[A-Za-z0-9][A-Za-z0-9_-]{0,214}\.sql$/u;

export interface MysqlMigrationFile {
  readonly filename: string;
  /** The 14-digit version Rehearsal's history keeps, from the folder's format. */
  readonly version: string;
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
    }
  | {
      /** The file was still running when the client's time budget ended. */
      readonly status: "stopped";
      readonly applied: readonly string[];
      readonly filename: string;
      readonly budgetMilliseconds: number;
      /** The server kept what ran, and may still finish the statement it was sent. */
      readonly partialStateRetained: true;
    };

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** The history row for one file, after the file ran. */
export const mysqlHistoryInsertSql = (
  file: MysqlMigrationFile,
  engine: MysqlEngine = MYSQL_ENGINE,
) => {
  if (
    !MYSQL_MIGRATION_FILENAME.test(file.filename) ||
    !/^[0-9]{14}$/u.test(file.version) ||
    !/^[a-f0-9]{64}$/u.test(file.sha256)
  )
    throw new Error(
      `${engine.label} migration file name or digest is invalid.`,
    );
  return `INSERT INTO \`${mysqlHistoryTable(engine.id)}\` (\`version\`, \`filename\`, \`sha256\`) VALUES (${quote(file.version)}, ${quote(file.filename)}, ${quote(file.sha256)});`;
};

/**
 * What one file sends: the whole file, or for Drizzle each section between
 * `--> statement-breakpoint` lines, with the line it starts on.
 */
const fileParts = (file: MysqlMigrationFile, tool: MysqlToolKind | null) => {
  if (tool !== "drizzle") return [{ sql: file.sql, firstLine: 1 }];
  let line = 1;
  return file.sql.split(DRIZZLE_BREAKPOINT).map((sql) => {
    const part = { sql, firstLine: line };
    line += sql.split("\n").length - 1;
    return part;
  });
};

/**
 * Apply `files` in order. Refuses before any SQL when a dirty receipt is present, and
 * stops at the first file that fails, leaving its receipt. With `tool`, the tool's
 * history table is created beside Rehearsal's and each file gets the tool's row too.
 */
export const applyMysqlPlainSql = async ({
  files,
  run,
  receipts,
  engine = MYSQL_ENGINE,
  tool = null,
  now = () => new Date(),
}: {
  readonly files: readonly MysqlMigrationFile[];
  readonly run: (sql: string) => Promise<MysqlClientResult>;
  readonly receipts: MysqlDirtyReceipts;
  readonly engine?: MysqlEngine;
  readonly tool?: MysqlToolKind | null;
  readonly now?: () => Date;
}): Promise<MysqlPlainSqlOutcome> => {
  const dirty = await receipts.read();
  if (dirty !== null)
    throw new Error(
      `${engine.label} sandbox has a partly applied migration, ${dirty}; reset recreates it from the baseline.`,
    );
  let previous = "";
  for (const file of files) {
    if (
      !MYSQL_MIGRATION_FILENAME.test(file.filename) ||
      !/^[0-9]{14}$/u.test(file.version) ||
      file.version <= previous
    )
      throw new Error(
        `${engine.label} migration files must be named and ordered.`,
      );
    previous = file.version;
    // Drizzle's migrator sends an empty section as a query, which the server refuses.
    if (
      tool === "drizzle" &&
      fileParts(file, tool).some((part) => part.sql.trim() === "")
    )
      throw new Error(
        `${engine.label} Drizzle migration ${file.filename} has an empty section between --> statement-breakpoint lines, which Drizzle's migrator would send to the server as an empty query.`,
      );
  }
  const created = await run(mysqlHistoryTableSql(engine.id));
  if (created.status !== 0)
    throw new Error(`${engine.label} history table could not be created.`);
  if (tool !== null) {
    const toolTable = await run(mysqlToolHistoryTableSql(tool));
    if (toolTable.status !== 0)
      throw new Error(
        `${engine.label} ${tool === "prisma" ? "Prisma" : "Drizzle"} history table could not be created.`,
      );
  }
  const applied: string[] = [];
  for (const file of files) {
    await receipts.write(file.filename);
    const startedAt = now();
    for (const part of fileParts(file, tool)) {
      let result: MysqlClientResult;
      try {
        result = await run(part.sql);
      } catch (error) {
        // Only the file's own SQL: a history statement that slow is the engine's fault.
        if (!(error instanceof MysqlCommandBudgetError)) throw error;
        return {
          status: "stopped",
          applied,
          filename: file.filename,
          budgetMilliseconds: error.budgetMilliseconds,
          partialStateRetained: true,
        };
      }
      if (result.status === 0) continue;
      const error = parseMysqlClientError(result.stderr);
      return {
        status: "failed",
        applied,
        filename: file.filename,
        error: {
          ...error,
          // The client counts lines from the section's start; report the file's.
          line: error.line === null ? null : part.firstLine + error.line - 1,
        },
        exit: result.status,
        stderrBytes: Buffer.byteLength(result.stderr),
        providerError:
          readProviderError({ provider: "mysql", stderr: result.stderr }) ??
          null,
        partialStateRetained: true,
      };
    }
    const own = mysqlHistoryInsertSql(file, engine);
    const recorded = await run(
      tool === null
        ? own
        : `START TRANSACTION;\n${own}\n${mysqlToolHistoryInsertSql({ kind: tool, file, startedAt, finishedAt: now(), engine })}\nCOMMIT;`,
    );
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
