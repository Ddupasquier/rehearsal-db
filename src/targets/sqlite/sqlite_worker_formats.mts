/**
 * Inside the SQLite worker: a migration format's SQL and history rows. For dbmate
 * 2.39.0 that is each file's up blocks and dbmate's own `schema_migrations` table;
 * for Flyway 13.15.0 each versioned file as it is and Flyway's own
 * `flyway_schema_history` table; for wrangler 4.177.0's D1 each numbered file as it
 * is and wrangler's own `d1_migrations` table; for drizzle-orm 0.45.4 each journal
 * file in sections and Drizzle's own `__drizzle_migrations` table; for Prisma
 * Migrate 7.10.1 each folder's migration.sql and Prisma's own `_prisma_migrations`
 * table. Each table is created and filled the way the tool's SQLite support does
 * it. The whole candidate still runs in the worker's one transaction under its
 * authorizer.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  D1_FILE,
  D1_HISTORY_TABLE_SQL,
} from "../../runtime/migrations/formats/d1_format.mjs";
import { dbmateUpSql } from "../../runtime/migrations/formats/dbmate_format.mjs";
import { DRIZZLE_SQLITE_HISTORY_TABLE_SQL } from "../../runtime/migrations/formats/drizzle_sqlite_format.mjs";
import { flywayChecksum } from "../../runtime/migrations/formats/flyway_checksum.mjs";
import {
  PRISMA_SQLITE_HISTORY_TABLE_SQL,
  prismaMigrationName,
} from "../../runtime/migrations/formats/prisma_sqlite_format.mjs";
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
  readonly version?: string;
}

/** dbmate's SQLite history table, exactly as dbmate creates it. */
export const DBMATE_SQLITE_HISTORY_TABLE_SQL =
  'create table if not exists "schema_migrations" (version varchar(128) primary key)';
/**
 * Flyway's SQLite history table and index, as Flyway creates them when the table is
 * missing. SQLite stores this text, so `sqlite_schema` matches a Flyway-built file.
 */
export const FLYWAY_SQLITE_HISTORY_TABLE_SQL = `CREATE TABLE "flyway_schema_history" (
    "installed_rank" INT NOT NULL PRIMARY KEY,
    "version" VARCHAR(50),
    "description" VARCHAR(200) NOT NULL,
    "type" VARCHAR(20) NOT NULL,
    "script" VARCHAR(1000) NOT NULL,
    "checksum" INT,
    "installed_by" VARCHAR(100) NOT NULL,
    "installed_on" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')),
    "execution_time" INT NOT NULL,
    "success" BOOLEAN NOT NULL
);
CREATE INDEX "flyway_schema_history_s_idx" ON "flyway_schema_history" ("success");`;
const HISTORY_LIMIT = 1000;
const FLYWAY_FILE = /^V([0-9]{14})__([A-Za-z0-9_-]+)\.sql$/u;

/**
 * One Flyway history row as Rehearsal compares it: what `flyway validate` checks
 * for an applied migration. The parent builds the same text from each file.
 */
export const flywaySqliteHistoryEntry = (row: {
  readonly version: string | null;
  readonly script: string;
  readonly checksum: number | null;
  readonly success: number;
}) =>
  createHash("sha256")
    .update(
      `${row.version ?? ""}:${row.script}:${row.checksum ?? ""}:${row.success}`,
    )
    .digest("hex");

/**
 * One finished Prisma row as Rehearsal compares it: the folder name and checksum
 * `prisma migrate deploy` checks. The parent builds the same text from each file.
 */
export const prismaSqliteHistoryEntry = (name: string, checksum: string) =>
  createHash("sha256").update(`${name}\n${checksum}`).digest("hex");

/** The SQL the worker runs for one file: dbmate's up blocks on the file's own lines, or the file as it is. */
export const formatMigration = (
  migration: Migration,
  format: SqliteWorkerMigrationFormat | undefined,
): Migration =>
  format === "dbmate"
    ? { ...migration, sql: dbmateUpSql(migration.filename, migration.sql) }
    : migration;

const tableExists = (db: Database, name: string) =>
  db
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=? COLLATE NOCASE",
    )
    .get(name) !== undefined;

/** Each tool creates its history table before it applies anything. */
export const createToolHistory = (
  db: Database,
  format: SqliteWorkerMigrationFormat | undefined,
) => {
  if (format === "dbmate") db.exec(DBMATE_SQLITE_HISTORY_TABLE_SQL);
  // Flyway creates the table and its index only when the table is missing.
  if (format === "flyway" && !tableExists(db, "flyway_schema_history"))
    db.exec(FLYWAY_SQLITE_HISTORY_TABLE_SQL);
  if (format === "d1") db.exec(D1_HISTORY_TABLE_SQL);
  if (format === "drizzle") db.exec(DRIZZLE_SQLITE_HISTORY_TABLE_SQL);
  if (format === "prisma" && !tableExists(db, "_prisma_migrations"))
    db.exec(PRISMA_SQLITE_HISTORY_TABLE_SQL);
};

/**
 * Each tool records a file after its SQL, in the same transaction: dbmate its
 * version, Flyway its success row with the next rank and the elapsed milliseconds.
 * Flyway's SQLite connection has no user, so `installed_by` is empty, as Flyway
 * writes it. D1 inserts only the file name; SQLite fills in the id and
 * `applied_at`, as on a wrangler-built file. Prisma writes a finished row with a
 * random id, the file's SHA-256 and its start and finish in Unix milliseconds.
 */
export const recordToolHistory = (
  db: Database,
  migration: Migration,
  format: SqliteWorkerMigrationFormat | undefined,
  elapsedMilliseconds: number,
) => {
  if (format === "dbmate") {
    const version = /^([0-9]+)_/u.exec(migration.filename)?.[1];
    if (version === undefined) throw new Error("SQLite job refused.");
    db.prepare('insert into "schema_migrations" (version) values (?)').run(
      version,
    );
  }
  if (format === "d1") {
    if (!D1_FILE.test(migration.filename))
      throw new Error("SQLite job refused.");
    db.prepare('INSERT INTO "d1_migrations" (name) values (?)').run(
      migration.filename,
    );
  }
  // Drizzle records the SHA-256 of the file's text and the journal's `when`.
  if (format === "drizzle") {
    const createdAt = Number(migration.version);
    if (
      !/^[0-9]{14}$/u.test(migration.version ?? "") ||
      !Number.isSafeInteger(createdAt) ||
      createdAt <= 0
    )
      throw new Error("SQLite job refused.");
    db.prepare(
      'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES(?, ?)',
    ).run(migration.sha256, createdAt);
  }
  if (format === "prisma") {
    const name = prismaMigrationName(migration.filename);
    if (name === undefined || !/^[a-f0-9]{64}$/u.test(migration.sha256))
      throw new Error("SQLite job refused.");
    const finished = Date.now();
    db.prepare(
      'INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count") VALUES (?, ?, ?, ?, NULL, NULL, ?, 1)',
    ).run(
      randomUUID(),
      migration.sha256,
      finished,
      name,
      finished - Math.max(0, Math.round(elapsedMilliseconds)),
    );
  }
  if (format === "flyway") {
    const match = FLYWAY_FILE.exec(migration.filename);
    if (!match) throw new Error("SQLite job refused.");
    db.prepare(
      `INSERT INTO "flyway_schema_history" ("installed_rank", "version", "description", "type", "script", "checksum", "installed_by", "execution_time", "success") SELECT coalesce(max("installed_rank"), 0) + 1, ?, ?, 'SQL', ?, ?, '', ?, 1 FROM "flyway_schema_history"`,
    ).run(
      match[1]!,
      match[2]!.replaceAll("_", " "),
      migration.filename,
      flywayChecksum(migration.sql),
      Math.max(0, Math.round(elapsedMilliseconds)),
    );
  }
};

const text = (value: Value) =>
  typeof value === "string" && value.length <= 128 ? value : "";

/** One Flyway row's entry, or "" when a value has a type Flyway never writes. */
const flywayEntry = (row: Record<string, Value>) =>
  (row.version === null || typeof row.version === "string") &&
  typeof row.script === "string" &&
  (row.checksum === null || typeof row.checksum === "number") &&
  typeof row.success === "number"
    ? flywaySqliteHistoryEntry({
        version: row.version,
        script: row.script,
        checksum: row.checksum,
        success: row.success,
      })
    : "";

/**
 * The tool's history rows, in order, for the parent to compare with Rehearsal's own
 * journal: dbmate's versions, or a digest of each Flyway row. Never other values,
 * and never more than one row past the limit.
 */
export const readToolHistory = (
  db: Database,
  format: SqliteWorkerMigrationFormat | undefined,
): readonly string[] | undefined => {
  if (format === undefined) return undefined;
  const table =
    format === "dbmate"
      ? "schema_migrations"
      : format === "d1"
        ? "d1_migrations"
        : format === "drizzle"
          ? "__drizzle_migrations"
          : format === "prisma"
            ? "_prisma_migrations"
            : "flyway_schema_history";
  if (!tableExists(db, table)) return [];
  try {
    if (format === "dbmate")
      return db
        .prepare(
          `SELECT version FROM "schema_migrations" ORDER BY version LIMIT ${HISTORY_LIMIT + 1}`,
        )
        .all()
        .map(({ version }) => text(version ?? null));
    // wrangler lists applied migrations by id, the order they were applied.
    if (format === "d1")
      return db
        .prepare(
          `SELECT name FROM "d1_migrations" ORDER BY id LIMIT ${HISTORY_LIMIT + 1}`,
        )
        .all()
        .map(({ name }) => text(name ?? null));
    // Drizzle reads its newest row by created_at; each row is its hash and time.
    if (format === "drizzle")
      return db
        .prepare(
          `SELECT hash, created_at FROM "__drizzle_migrations" ORDER BY created_at, rowid LIMIT ${HISTORY_LIMIT + 1}`,
        )
        .all()
        .map(({ hash, created_at }) =>
          typeof hash === "string" &&
          /^[a-f0-9]{64}$/u.test(hash) &&
          (typeof created_at === "number" || typeof created_at === "bigint") &&
          Number.isSafeInteger(Number(created_at))
            ? `${hash}:${Number(created_at)}`
            : "",
        );
    // Prisma lists rows by started_at and skips those resolved as rolled back; a
    // row that never finished stops `prisma migrate deploy`.
    if (format === "prisma")
      return db
        .prepare(
          `SELECT migration_name, checksum, finished_at FROM "_prisma_migrations" WHERE rolled_back_at IS NULL ORDER BY started_at, rowid LIMIT ${HISTORY_LIMIT + 1}`,
        )
        .all()
        .map(({ migration_name, checksum, finished_at }) =>
          typeof migration_name === "string" &&
          migration_name.length <= 200 &&
          typeof checksum === "string" &&
          /^[a-f0-9]{64}$/u.test(checksum) &&
          finished_at !== null &&
          finished_at !== undefined
            ? prismaSqliteHistoryEntry(migration_name, checksum)
            : "",
        );
    return db
      .prepare(
        `SELECT "version", "script", "checksum", "success" FROM "flyway_schema_history" ORDER BY "installed_rank" LIMIT ${HISTORY_LIMIT + 1}`,
      )
      .all()
      .map(flywayEntry);
  } catch {
    return [""];
  }
};
