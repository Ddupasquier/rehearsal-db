/**
 * Purpose: The engine block a MySQL baseline (format 9) carries. A MySQL baseline holds
 * MySQL migration SQL and rows typed for MySQL, so it records the engine and the server
 * settings that change what its migrations accept; Cores before format 9 refuse it, and
 * the PostgreSQL and Supabase targets refuse it by name.
 */
import { assertMysqlServerSettings } from "../targets/mysql/mysql_server.mjs";

export const MYSQL_BASELINE_FORMAT_VERSION = 9 as const;

export interface MysqlBaselineEngine {
  readonly engine: "mysql";
  readonly version: "8.4";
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
    value.engine !== "mysql" ||
    value.version !== "8.4" ||
    typeof value.sqlMode !== "string" ||
    typeof value.collation !== "string"
  )
    throw new Error("The MySQL baseline's engine block is invalid.");
  assertMysqlServerSettings({
    sqlMode: value.sqlMode,
    collation: value.collation,
    bufferPoolMiB: 128,
  });
  return Object.freeze({
    engine: "mysql",
    version: "8.4",
    sqlMode: value.sqlMode,
    collation: value.collation,
  });
};

/**
 * True when a manifest's format and engine block agree: format 9 exactly when a MySQL
 * block is present, and a MySQL baseline carries no native tool, schema snapshot or
 * Storage assets.
 */
export const mysqlBaselineShapeIsConsistent = (manifest: {
  readonly formatVersion: unknown;
  readonly mysql?: unknown;
  readonly nativeMigrations?: unknown;
  readonly storageAssets?: unknown;
  readonly files?: unknown;
}): boolean => {
  const isMysql = manifest.formatVersion === MYSQL_BASELINE_FORMAT_VERSION;
  if (isMysql !== (manifest.mysql !== undefined)) return false;
  if (!isMysql) return true;
  try {
    parseMysqlBaselineEngine(manifest.mysql);
  } catch {
    return false;
  }
  return (
    manifest.nativeMigrations === undefined &&
    isRecord(manifest.storageAssets) &&
    Object.keys(manifest.storageAssets).length === 0 &&
    isRecord(manifest.files) &&
    !Object.hasOwn(manifest.files, "production-schema.sql")
  );
};

/** For the PostgreSQL and Supabase targets: a MySQL baseline is never theirs. */
export const refuseMysqlBaseline = (
  manifest: { readonly formatVersion: unknown },
  target: "PostgreSQL" | "Supabase",
): void => {
  if (manifest.formatVersion === MYSQL_BASELINE_FORMAT_VERSION)
    throw new Error(
      `The active baseline was made for MySQL; the ${target} target can't restore it. Create a baseline for this target, then retry.`,
    );
};
