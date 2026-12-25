/**
 * Inside the SQLite worker: a migration format's SQL and history rows. For dbmate
 * 2.39.0 that is each file's up blocks and dbmate's own `schema_migrations` table,
 * created and filled the way dbmate's SQLite driver does it. The whole candidate
 * still runs in the worker's one transaction under its authorizer.
 */
import { dbmateUpSql } from "../../runtime/migrations/formats/dbmate_format.mjs";
import type { SqliteWorkerMigrationFormat } from "./sqlite_worker_contract.mjs";

type Value = null | string | number | bigint | Uint8Array;
interface Statement {
  all(...args: Value[]): Record<string, Value>[];
  get(...args: Value[]): Record<string, Value> | undefined;
  run(...args: Value[]): unknown;
}
interface Database {
  exec(sql: string): void;
  prepare(sql: string): Statement;
}
interface Migration {
  readonly filename: string;
  readonly sql: string;
  readonly sha256: string;
}

/** dbmate's SQLite history table, exactly as dbmate creates it. */
export const DBMATE_SQLITE_HISTORY_TABLE_SQL =
  'create table if not exists "schema_migrations" (version varchar(128) primary key)';
const DBMATE_HISTORY_LIMIT = 1000;

/** The SQL the worker runs for one file: dbmate's up blocks, on the file's own lines. */
export const formatMigration = (
  migration: Migration,
  format: SqliteWorkerMigrationFormat | undefined,
): Migration =>
  format === "dbmate"
    ? { ...migration, sql: dbmateUpSql(migration.filename, migration.sql) }
    : migration;

/** dbmate creates its history table before it applies anything. */
export const createToolHistory = (
  db: Database,
  format: SqliteWorkerMigrationFormat | undefined,
) => {
  if (format === "dbmate") db.exec(DBMATE_SQLITE_HISTORY_TABLE_SQL);
};

/** dbmate records a file's version after its SQL, in the same transaction. */
export const recordToolHistory = (
  db: Database,
  migration: Migration,
  format: SqliteWorkerMigrationFormat | undefined,
) => {
  if (format !== "dbmate") return;
  const version = /^([0-9]+)_/u.exec(migration.filename)?.[1];
  if (version === undefined) throw new Error("SQLite job refused.");
  db.prepare('insert into "schema_migrations" (version) values (?)').run(
    version,
  );
};

/**
 * The versions in the tool's history table, in order, for the parent to compare
 * with Rehearsal's own journal. Never row values beyond the version column, and
 * never more than one row past the limit.
 */
export const readToolHistory = (
  db: Database,
  format: SqliteWorkerMigrationFormat | undefined,
): readonly string[] | undefined => {
  if (format !== "dbmate") return undefined;
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations' COLLATE NOCASE",
      )
      .get()
  )
    return [];
  try {
    return db
      .prepare(
        `SELECT version FROM "schema_migrations" ORDER BY version LIMIT ${DBMATE_HISTORY_LIMIT + 1}`,
      )
      .all()
      .map(({ version }) =>
        typeof version === "string" && version.length <= 128 ? version : "",
      );
  } catch {
    return [""];
  }
};
