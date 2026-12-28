/**
 * Purpose: The engine block a MySQL or MariaDB baseline carries, and the three formats
 * such a baseline takes: 9 holds SQL migrations, 10 holds Knex migration code and 11
 * holds compiled TypeORM migrations, each of the last two with its native binding and
 * history. Any of them holds rows typed for its engine, so it records the engine, its
 * release line and the server settings that change what its migrations accept. A Core
 * that doesn't know a format refuses it; the PostgreSQL and Supabase targets refuse
 * all three by name, and the MySQL and MariaDB targets each refuse the other's.
 */
import {
  assertMysqlServerSettings,
  mysqlEngine,
} from "../targets/mysql/mysql_server.mjs";
import type { MysqlEngineId } from "../targets/mysql/mysql_server.mjs";

/** SQL migrations: plain files, or Prisma Migrate or Drizzle Kit files. */
export const MYSQL_BASELINE_FORMAT_VERSION = 9 as const;
/** Knex migration code, run only in the isolated worker. */
export const MYSQL_KNEX_BASELINE_FORMAT_VERSION = 10 as const;
/** Compiled TypeORM migrations, run only in the isolated worker. */
export const MYSQL_TYPEORM_BASELINE_FORMAT_VERSION = 11 as const;

/** The isolated tool each code-carrying format holds. */
const MYSQL_TOOL_FORMATS: Readonly<Record<number, "knex" | "typeorm">> = {
  [MYSQL_KNEX_BASELINE_FORMAT_VERSION]: "knex",
  [MYSQL_TYPEORM_BASELINE_FORMAT_VERSION]: "typeorm",
};

/** Whether a format version is one a MySQL or MariaDB baseline takes. */
export const isMysqlBaselineFormat = (formatVersion: unknown): boolean =>
  formatVersion === MYSQL_BASELINE_FORMAT_VERSION ||
  (typeof formatVersion === "number" &&
    Object.hasOwn(MYSQL_TOOL_FORMATS, formatVersion));

/** The format a MySQL or MariaDB baseline takes for the tool its binding names. */
export const mysqlBaselineFormatFor = (
  kind: string | undefined,
): 9 | 10 | 11 =>
  kind === "knex"
    ? MYSQL_KNEX_BASELINE_FORMAT_VERSION
    : kind === "typeorm"
      ? MYSQL_TYPEORM_BASELINE_FORMAT_VERSION
      : MYSQL_BASELINE_FORMAT_VERSION;

export interface MysqlBaselineEngine {
  readonly engine: MysqlEngineId;
  readonly version: "8.4" | "11.8";
  readonly sqlMode: string;
  readonly collation: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Read the block exactly; any other key or value refuses the baseline. */
export const parseMysqlBaselineEngine = (
  value: unknown,
): MysqlBaselineEngine => {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(",") !==
      "collation,engine,sqlMode,version" ||
    (value.engine !== "mysql" && value.engine !== "mariadb") ||
    value.version !== mysqlEngine(value.engine).version ||
    typeof value.sqlMode !== "string" ||
    typeof value.collation !== "string"
  )
    throw new Error("The baseline's MySQL engine block is invalid.");
  const engine = mysqlEngine(value.engine);
  assertMysqlServerSettings(
    { sqlMode: value.sqlMode, collation: value.collation, bufferPoolMiB: 128 },
    engine,
  );
  return Object.freeze({
    engine: engine.id,
    version: engine.version,
    sqlMode: value.sqlMode,
    collation: value.collation,
  });
};

/** The SQL file formats a format 9 baseline may hold besides plain SQL. */
const isMysqlToolFormat = (value: unknown) =>
  isRecord(value) &&
  Object.keys(value).join(",") === "kind" &&
  (value.kind === "prisma" || value.kind === "drizzle");

/** A tool's binding made for the engine: `mysql2`, and the engine as its provider. */
const isToolBindingFor = (
  value: unknown,
  kind: "knex" | "typeorm",
  engine: MysqlEngineId,
): boolean =>
  isRecord(value) &&
  value.kind === kind &&
  value.driver === "mysql2" &&
  value.provider === engine;

/**
 * True when a manifest's format and engine block agree: format 9, 10 or 11 exactly
 * when an engine block is present, and such a baseline carries no schema snapshot or
 * Storage assets. Format 9 carries no native tool and names Prisma or Drizzle files
 * or none; only a format 9 baseline names those two, since elsewhere they are native
 * tools. Format 10 carries a Knex binding, and format 11 a TypeORM one, made for the
 * same engine, and neither names a file format. The binding itself is parsed where
 * every native binding is.
 */
export const mysqlBaselineShapeIsConsistent = (manifest: {
  readonly formatVersion: unknown;
  readonly mysql?: unknown;
  readonly nativeMigrations?: unknown;
  readonly storageAssets?: unknown;
  readonly files?: unknown;
  readonly migrationFormat?: unknown;
}): boolean => {
  const isMysql = isMysqlBaselineFormat(manifest.formatVersion);
  if (isMysql !== (manifest.mysql !== undefined)) return false;
  if (!isMysql)
    return (
      !isMysqlToolFormat(manifest.migrationFormat) &&
      !(
        isRecord(manifest.nativeMigrations) &&
        manifest.nativeMigrations.driver === "mysql2"
      )
    );
  let engine: MysqlBaselineEngine;
  try {
    engine = parseMysqlBaselineEngine(manifest.mysql);
  } catch {
    return false;
  }
  const toolKind = MYSQL_TOOL_FORMATS[manifest.formatVersion as number];
  if (
    toolKind
      ? manifest.migrationFormat !== undefined ||
        !isToolBindingFor(manifest.nativeMigrations, toolKind, engine.engine)
      : manifest.nativeMigrations !== undefined ||
        (manifest.migrationFormat !== undefined &&
          !isMysqlToolFormat(manifest.migrationFormat))
  )
    return false;
  return (
    isRecord(manifest.storageAssets) &&
    Object.keys(manifest.storageAssets).length === 0 &&
    isRecord(manifest.files) &&
    !Object.hasOwn(manifest.files, "production-schema.sql")
  );
};

/** The engine a MySQL-family baseline was made for, for naming it in a refusal. */
const madeFor = (manifest: { readonly mysql?: unknown }): string =>
  isRecord(manifest.mysql) && manifest.mysql.engine === "mariadb"
    ? "MariaDB"
    : "MySQL";

/** For the PostgreSQL and Supabase targets: a MySQL or MariaDB baseline is never theirs. */
export const refuseMysqlBaseline = (
  manifest: { readonly formatVersion: unknown; readonly mysql?: unknown },
  target: "PostgreSQL" | "Supabase",
): void => {
  if (isMysqlBaselineFormat(manifest.formatVersion))
    throw new Error(
      `The active baseline was made for ${madeFor(manifest)}; the ${target} target can't restore it. Create a baseline for this target, then retry.`,
    );
};

/**
 * For the MySQL and MariaDB targets: the baseline must be format 9, 10 or 11 and made
 * for the same engine. Returns its engine block.
 */
export const requireMysqlBaselineFor = (
  manifest: { readonly formatVersion: unknown; readonly mysql?: unknown },
  engine: MysqlEngineId,
): MysqlBaselineEngine => {
  const label = mysqlEngine(engine).label;
  if (!isMysqlBaselineFormat(manifest.formatVersion))
    throw new Error(
      `The active baseline wasn't made for ${label}. Create one for this project with rehearsal baseline create, then retry.`,
    );
  const block = parseMysqlBaselineEngine(manifest.mysql);
  if (block.engine !== engine)
    throw new Error(
      `The active baseline was made for ${madeFor(manifest)}; the ${label} target can't restore it. Create one for this project with rehearsal baseline create, then retry.`,
    );
  return block;
};
