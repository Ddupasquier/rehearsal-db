/**
 * A migration format whose SQL Rehearsal applies itself, writing that tool's own
 * history rows. Unlike `migrationTool`, no tool package or binary is pinned or run.
 */
import {
  assertKnownKeys,
  assertPlainObject,
} from "./configuration_validation.mjs";
import { normalizeMigrationTool } from "./configuration_migration_tool.mjs";

export interface DbmateMigrationFormat {
  readonly kind: "dbmate";
}

export interface GolangMigrateMigrationFormat {
  readonly kind: "golang-migrate";
}

export interface FlywayMigrationFormat {
  readonly kind: "flyway";
  /**
   * Flyway's `postgresql.transactional.lock`, true by default. When it is on,
   * Rehearsal refuses a candidate that would wait forever on Flyway's lock.
   */
  readonly transactionalLock?: boolean;
}

export type MigrationFormat =
  DbmateMigrationFormat | GolangMigrateMigrationFormat | FlywayMigrationFormat;

/**
 * Cloudflare D1's numbered migration files, as wrangler 4.177.0 applies them to a
 * local D1 database, with wrangler's own `d1_migrations` table. SQLite only.
 */
export interface D1MigrationFormat {
  readonly kind: "d1";
}

/** The drivers whose drizzle-orm migrator a SQLite rehearsal can follow. */
export const DRIZZLE_SQLITE_DRIVERS = ["libsql", "better-sqlite3"] as const;
export type DrizzleSqliteDriver = (typeof DRIZZLE_SQLITE_DRIVERS)[number];

/**
 * Drizzle Kit's SQL files and `meta/_journal.json`, as drizzle-orm 0.45.4's SQLite
 * migrator applies them, with Drizzle's own `__drizzle_migrations` table. SQLite
 * only: on PostgreSQL, Drizzle Kit runs as `migrationTool`.
 */
export interface DrizzleSqliteMigrationFormat {
  readonly kind: "drizzle";
  /**
   * The driver the project applies its migrations with. `libsql`, the default, is
   * what `drizzle-kit migrate` uses when `@libsql/client` is installed: foreign keys
   * are off while migrations run. `better-sqlite3` keeps them on, as drizzle-orm's
   * better-sqlite3 migrator does, so a statement that breaks one fails.
   */
  readonly driver?: DrizzleSqliteDriver;
}

/**
 * Prisma Migrate's migration folders, as Prisma 7.10.1's `migrate deploy` applies
 * them on SQLite, with Prisma's own `_prisma_migrations` table. SQLite only: on
 * PostgreSQL, Prisma runs as `migrationTool`.
 */
export interface PrismaSqliteMigrationFormat {
  readonly kind: "prisma";
}

const FORMAT_KINDS: readonly MigrationFormat["kind"][] = [
  "dbmate",
  "golang-migrate",
  "flyway",
];

export const normalizeMigrationFormat = (
  value: unknown,
): MigrationFormat | null => {
  if (value === undefined) return null;
  const format = assertPlainObject(value, "config.postgresql.migrationFormat");
  const kind = FORMAT_KINDS.find((known) => known === format.kind);
  assertKnownKeys(
    format,
    kind === "flyway" ? ["kind", "transactionalLock"] : ["kind"],
    "config.postgresql.migrationFormat",
  );
  if (format.kind === "d1")
    throw new Error(
      'config.postgresql.migrationFormat.kind "d1" is for SQLite only: Cloudflare D1 runs on SQLite. Set it as config.sqlite.migrationFormat.',
    );
  if (format.kind === "drizzle")
    throw new Error(
      'config.postgresql.migrationFormat.kind "drizzle" is for SQLite only. On PostgreSQL, Rehearsal runs Drizzle Kit itself: set config.postgresql.migrationTool: { kind: "drizzle", ... }.',
    );
  if (format.kind === "prisma")
    throw new Error(
      'config.postgresql.migrationFormat.kind "prisma" is for SQLite only. On PostgreSQL, Rehearsal runs Prisma itself: set config.postgresql.migrationTool: { kind: "prisma", ... }.',
    );
  if (kind === undefined)
    throw new Error(
      'config.postgresql.migrationFormat.kind must be "dbmate", "golang-migrate" or "flyway", the formats Rehearsal reads so far.',
    );
  if (kind !== "flyway" || format.transactionalLock === undefined)
    return Object.freeze({ kind });
  if (typeof format.transactionalLock !== "boolean")
    throw new Error(
      "config.postgresql.migrationFormat.transactionalLock must be true or false, matching the project's flyway.postgresql.transactional.lock setting.",
    );
  return Object.freeze({
    kind,
    transactionalLock: format.transactionalLock,
  });
};

/**
 * The formats a SQLite rehearsal reads so far. Flyway's `transactionalLock` is a
 * PostgreSQL setting, so a SQLite Flyway format has only its kind.
 */
export type SqliteMigrationFormat =
  | DbmateMigrationFormat
  | { readonly kind: "flyway" }
  | D1MigrationFormat
  | DrizzleSqliteMigrationFormat
  | PrismaSqliteMigrationFormat;

export const normalizeSqliteMigrationFormat = (
  value: unknown,
): SqliteMigrationFormat | null => {
  if (value === undefined) return null;
  const format = assertPlainObject(value, "config.sqlite.migrationFormat");
  assertKnownKeys(
    format,
    format.kind === "drizzle" ? ["kind", "driver"] : ["kind"],
    "config.sqlite.migrationFormat",
  );
  // golang-migrate's official image has no SQLite driver, so the real tool could
  // never check the rows Rehearsal would write.
  if (format.kind === "golang-migrate")
    throw new Error(
      'config.sqlite.migrationFormat.kind "golang-migrate" is for PostgreSQL only: golang-migrate\'s official image has no SQLite driver. SQLite projects can use "dbmate", "flyway", "d1", "drizzle" or "prisma".',
    );
  if (
    format.kind !== "dbmate" &&
    format.kind !== "flyway" &&
    format.kind !== "d1" &&
    format.kind !== "drizzle" &&
    format.kind !== "prisma"
  )
    throw new Error(
      'config.sqlite.migrationFormat.kind must be "dbmate", "flyway", "d1", "drizzle" or "prisma", the formats Rehearsal reads for SQLite so far.',
    );
  if (format.kind !== "drizzle" || format.driver === undefined)
    return Object.freeze({ kind: format.kind });
  const driver = DRIZZLE_SQLITE_DRIVERS.find(
    (known) => known === format.driver,
  );
  if (driver === undefined)
    throw new Error(
      'config.sqlite.migrationFormat.driver must be "libsql" or "better-sqlite3", the driver your project applies Drizzle migrations with. Leave it out for "libsql", which drizzle-kit migrate uses when @libsql/client is installed.',
    );
  return Object.freeze({ kind: format.kind, driver });
};

/**
 * The formats a MySQL or MariaDB rehearsal reads so far: Prisma Migrate folders and
 * Drizzle Kit journals, applied by Rehearsal with each tool's own history table.
 */
export type MysqlMigrationFormat =
  PrismaSqliteMigrationFormat | { readonly kind: "drizzle" };

export const normalizeMysqlMigrationFormat = (
  value: unknown,
  block: "mysql" | "mariadb",
): MysqlMigrationFormat | null => {
  if (value === undefined) return null;
  const path = `config.${block}.migrationFormat`;
  const format = assertPlainObject(value, path);
  assertKnownKeys(format, ["kind"], path);
  if (format.kind === "d1")
    throw new Error(
      `${path}.kind "d1" is for SQLite only: Cloudflare D1 runs on SQLite.`,
    );
  if (format.kind !== "prisma" && format.kind !== "drizzle")
    throw new Error(
      `${path}.kind must be "prisma" or "drizzle", the formats Rehearsal reads for ${block === "mariadb" ? "MariaDB" : "MySQL"} so far. Leave migrationFormat out for plain SQL files.`,
    );
  return Object.freeze({ kind: format.kind });
};

/**
 * The `migrationTool` or `migrationFormat` field of `config.postgresql`. A pinned
 * tool and a format Rehearsal applies itself exclude each other.
 */
export const normalizeMigrationMethod = (postgresql: {
  readonly migrationTool?: unknown;
  readonly migrationFormat?: unknown;
}) => {
  const { migrationTool, migrationFormat } = postgresql;
  if (migrationTool !== undefined && migrationFormat !== undefined)
    throw new Error(
      "config.postgresql sets both migrationTool and migrationFormat. Keep migrationTool for a pinned tool that Rehearsal runs, or migrationFormat for SQL files Rehearsal applies itself.",
    );
  if (migrationTool !== undefined)
    return { migrationTool: normalizeMigrationTool(migrationTool)! };
  if (migrationFormat !== undefined)
    return { migrationFormat: normalizeMigrationFormat(migrationFormat)! };
  return {};
};
