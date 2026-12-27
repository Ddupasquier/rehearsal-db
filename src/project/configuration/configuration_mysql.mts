/** Own MySQL-only configuration defaults and the server settings a baseline records. */
import { assertRelativePath } from "./configuration_validation.mjs";
import type { PlainObject } from "./configuration_validation.mjs";
import {
  DEFAULT_MYSQL_SERVER_SETTINGS,
  assertMysqlServerSettings,
} from "../../targets/mysql/mysql_server.mjs";

const MYSQL_NAME = /^[a-z][a-z0-9_]{0,31}$/u;
const SYSTEM_DATABASES = new Set([
  "mysql",
  "sys",
  "information_schema",
  "performance_schema",
]);

const assertMysqlName = (value: unknown, path: string): string => {
  if (typeof value !== "string" || !MYSQL_NAME.test(value))
    throw new Error(
      `${path} must be a lowercase MySQL name of at most 32 letters, digits or underscores.`,
    );
  return value;
};

const settingError = (path: string, error: unknown): Error =>
  new Error(
    `${path}: ${error instanceof Error ? error.message : String(error)}`,
  );

export const normalizeMysqlConfiguration = (
  mysql: PlainObject | null,
  resources: PlainObject,
) => {
  if (!mysql) return null;
  for (const key of ["restoreCache", "capacityAdmission"] as const)
    if ((resources[key] as Record<string, unknown> | undefined)?.enabled)
      throw new Error(
        `config.resources.${key} is not supported by the MySQL target yet.`,
      );
  const user = assertMysqlName(mysql.user ?? "rehearsal", "config.mysql.user");
  if (user === "root")
    throw new Error(
      "config.mysql.user must not be root; the application gets its own user.",
    );
  const database = assertMysqlName(
    mysql.database ?? "app",
    "config.mysql.database",
  );
  if (SYSTEM_DATABASES.has(database))
    throw new Error(
      `config.mysql.database must not be MySQL's own ${database} database.`,
    );
  if (mysql.sqlMode !== undefined && typeof mysql.sqlMode !== "string")
    throw new Error("config.mysql.sqlMode must be a string.");
  if (mysql.collation !== undefined && typeof mysql.collation !== "string")
    throw new Error("config.mysql.collation must be a string.");
  const settings = {
    sqlMode:
      (mysql.sqlMode as string | undefined)?.toUpperCase() ??
      DEFAULT_MYSQL_SERVER_SETTINGS.sqlMode,
    collation:
      (mysql.collation as string | undefined) ??
      DEFAULT_MYSQL_SERVER_SETTINGS.collation,
    bufferPoolMiB: (mysql.bufferPoolMiB ??
      DEFAULT_MYSQL_SERVER_SETTINGS.bufferPoolMiB) as number,
  };
  try {
    assertMysqlServerSettings(settings);
  } catch (error) {
    throw settingError("config.mysql", error);
  }
  return Object.freeze({
    migrationDirectory: assertRelativePath(
      mysql.migrationDirectory,
      "config.mysql.migrationDirectory",
    ),
    runtimeWorkdir: assertRelativePath(
      mysql.runtimeWorkdir ?? ".rehearsal/runtime",
      "config.mysql.runtimeWorkdir",
    ),
    database,
    user,
    sqlMode: settings.sqlMode,
    collation: settings.collation,
    bufferPoolMiB: settings.bufferPoolMiB,
  });
};

export type NormalizedMysqlConfiguration = NonNullable<
  ReturnType<typeof normalizeMysqlConfiguration>
>;
