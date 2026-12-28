/**
 * Purpose: The history tables Prisma Migrate 7.10.1 and drizzle-orm 0.45.4 keep on
 * MySQL and MariaDB, created and filled the way each tool does, so the tool reads a
 * Rehearsal sandbox as one it migrated itself: `prisma migrate deploy` and Drizzle's
 * `migrate()` then find nothing left to apply. Rehearsal's own history table stays
 * the record it checks first; these rows are checked against it. SQL only: the
 * driver runs it. See docs/mysql.md.
 */
import { randomUUID } from "node:crypto";
import type { MysqlMigrationFormat } from "../../project/configuration/configuration_migration_format.mjs";
import { prismaMigrationName } from "../../runtime/migrations/formats/prisma_sqlite_format.mjs";
import type { MysqlEngine } from "./mysql_server.mjs";

export type MysqlToolKind = MysqlMigrationFormat["kind"];

/** Prisma's MySQL history table, as its schema engine creates it; MariaDB gets the same. */
export const PRISMA_MYSQL_HISTORY_TABLE_SQL = `CREATE TABLE IF NOT EXISTS _prisma_migrations (
    id                      VARCHAR(36) PRIMARY KEY NOT NULL,
    checksum                VARCHAR(64) NOT NULL,
    finished_at             DATETIME(3),
    migration_name          VARCHAR(255) NOT NULL,
    logs                    TEXT,
    rolled_back_at          DATETIME(3),
    started_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    applied_steps_count     INTEGER UNSIGNED NOT NULL DEFAULT 0
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`;

/** Drizzle's MySQL history table, as drizzle-orm's migrator creates it. */
export const DRIZZLE_MYSQL_HISTORY_TABLE_SQL = `create table if not exists \`__drizzle_migrations\` (
			id serial primary key,
			hash text not null,
			created_at bigint
		)`;

export const mysqlToolHistoryTable = (kind: MysqlToolKind) =>
  kind === "prisma" ? "_prisma_migrations" : "__drizzle_migrations";

export const mysqlToolHistoryTableSql = (kind: MysqlToolKind) =>
  kind === "prisma"
    ? PRISMA_MYSQL_HISTORY_TABLE_SQL
    : DRIZZLE_MYSQL_HISTORY_TABLE_SQL;

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** `YYYY-MM-DD HH:MM:SS.mmm` in UTC, as Prisma writes its DATETIME(3) columns. */
const datetime = (time: Date) =>
  time.toISOString().slice(0, 23).replace("T", " ");

/**
 * One applied file. Drizzle hashes the file's text; Rehearsal reads Drizzle files
 * only as valid UTF-8, so that is the SHA-256 of its bytes.
 */
export interface MysqlToolHistoryFile {
  readonly filename: string;
  readonly version: string;
  readonly sha256: string;
}

/**
 * The tool's row for one applied file. Prisma: a new id, the SHA-256 of
 * `migration.sql`, the folder name and one applied step. Drizzle: the SHA-256 of
 * the file's text and the journal's `when`, which Rehearsal keeps as the version.
 */
export const mysqlToolHistoryInsertSql = ({
  kind,
  file,
  startedAt,
  finishedAt,
  engine,
}: {
  readonly kind: MysqlToolKind;
  readonly file: MysqlToolHistoryFile;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly engine: MysqlEngine;
}): string => {
  if (
    !/^[0-9]{14}$/u.test(file.version) ||
    !/^[a-f0-9]{64}$/u.test(file.sha256)
  )
    throw new Error(`${engine.label} migration version or digest is invalid.`);
  if (kind === "drizzle")
    return `INSERT INTO \`__drizzle_migrations\` (\`hash\`, \`created_at\`) VALUES (${quote(file.sha256)}, ${Number(file.version)});`;
  const name = prismaMigrationName(file.filename);
  if (name === undefined)
    throw new Error(`${engine.label} Prisma migration name is invalid.`);
  return `INSERT INTO \`_prisma_migrations\` (\`id\`, \`checksum\`, \`finished_at\`, \`migration_name\`, \`logs\`, \`rolled_back_at\`, \`started_at\`, \`applied_steps_count\`) VALUES (${quote(randomUUID())}, ${quote(file.sha256)}, ${quote(datetime(finishedAt))}, ${quote(name)}, NULL, NULL, ${quote(datetime(startedAt))}, 1);`;
};

/** The tool's rows in apply order, one tab-separated line each. */
export const mysqlToolHistorySql = (kind: MysqlToolKind) =>
  kind === "prisma"
    ? "SELECT `migration_name`, `checksum`, `finished_at` IS NOT NULL, `rolled_back_at` IS NULL, `applied_steps_count` FROM `_prisma_migrations` ORDER BY `started_at`, `migration_name` LIMIT 10001;"
    : "SELECT `hash`, `created_at` FROM `__drizzle_migrations` ORDER BY `created_at`, `id` LIMIT 10001;";

/** The lines `mysqlToolHistorySql` returns for exactly these applied files. */
export const expectedMysqlToolHistory = (
  kind: MysqlToolKind,
  files: readonly MysqlToolHistoryFile[],
): readonly string[] =>
  files.map((file) =>
    kind === "prisma"
      ? `${prismaMigrationName(file.filename)}\t${file.sha256}\t1\t1\t1`
      : `${file.sha256}\t${Number(file.version)}`,
  );

/**
 * The tool's rows must list exactly the applied files, in order; otherwise the tool
 * would apply a migration again, skip one or refuse a changed file.
 */
export const checkMysqlToolHistory = ({
  kind,
  lines,
  applied,
  engine,
}: {
  readonly kind: MysqlToolKind;
  readonly lines: readonly string[];
  readonly applied: readonly MysqlToolHistoryFile[];
  readonly engine: MysqlEngine;
}): void => {
  const actual = lines.filter((line) => line !== "");
  const expected = expectedMysqlToolHistory(kind, applied);
  if (
    actual.length !== expected.length ||
    actual.some((line, index) => line !== expected[index])
  )
    throw new Error(
      `The ${engine.label} sandbox's ${mysqlToolHistoryTable(kind)} table doesn't list exactly the applied migrations, so ${kind === "prisma" ? "Prisma" : "Drizzle"} would read a different history; reset recreates it.`,
    );
};
