/**
 * Own the MySQL-family configuration defaults and the server settings a baseline
 * records. `config.mysql` and `config.mariadb` take the same keys; either becomes the
 * one normalized `mysql` block, which names its engine.
 */
import { normalizeMysqlMigrationFormat } from "./configuration_migration_format.mjs";
import { normalizeMysqlMigrationTool } from "./configuration_migration_tool.mjs";
import { assertRelativePath } from "./configuration_validation.mjs";
import type { PlainObject } from "./configuration_validation.mjs";
import {
  assertMysqlServerSettings,
  defaultMysqlServerSettings,
  mysqlEngine,
} from "../../targets/mysql/mysql_server.mjs";
import type { RehearsalRuntimeTargetId } from "../../targets/target.mjs";

const MYSQL_NAME = /^[a-z][a-z0-9_]{0,31}$/u;

const settingError = (path: string, error: unknown): Error =>
  new Error(
    `${path}: ${error instanceof Error ? error.message : String(error)}`,
  );

export const normalizeMysqlConfiguration = (
  mysql: PlainObject,
  resources: PlainObject,
  runtimeTarget: RehearsalRuntimeTargetId,
) => {
  const engine = mysqlEngine(runtimeTarget === "mariadb" ? "mariadb" : "mysql");
  const path = `config.${engine.id}`;
  const assertName = (value: unknown, key: string): string => {
    if (typeof value !== "string" || !MYSQL_NAME.test(value))
      throw new Error(
        `${path}.${key} must be a lowercase ${engine.label} name of at most 32 letters, digits or underscores.`,
      );
    return value;
  };
  for (const key of ["restoreCache", "capacityAdmission"] as const)
    if ((resources[key] as Record<string, unknown> | undefined)?.enabled)
      throw new Error(
        `config.resources.${key} is not supported by the ${engine.label} target yet.`,
      );
  const user = assertName(mysql.user ?? "rehearsal", "user");
  if (user === "root")
    throw new Error(
      `${path}.user must not be root; the application gets its own user.`,
    );
  const database = assertName(mysql.database ?? "app", "database");
  if (engine.systemDatabases.has(database))
    throw new Error(
      `${path}.database must not be ${engine.label}'s own ${database} database.`,
    );
  if (mysql.sqlMode !== undefined && typeof mysql.sqlMode !== "string")
    throw new Error(`${path}.sqlMode must be a string.`);
  if (mysql.collation !== undefined && typeof mysql.collation !== "string")
    throw new Error(`${path}.collation must be a string.`);
  const defaults = defaultMysqlServerSettings(engine);
  const settings = {
    sqlMode:
      (mysql.sqlMode as string | undefined)?.toUpperCase() ?? defaults.sqlMode,
    collation: (mysql.collation as string | undefined) ?? defaults.collation,
    bufferPoolMiB: (mysql.bufferPoolMiB ?? defaults.bufferPoolMiB) as number,
  };
  try {
    assertMysqlServerSettings(settings, engine);
  } catch (error) {
    throw settingError(path, error);
  }
  if (mysql.migrationTool !== undefined && mysql.migrationFormat !== undefined)
    throw new Error(
      `${path} sets both migrationTool and migrationFormat. Keep migrationTool for a pinned tool that Rehearsal runs, or migrationFormat for SQL files Rehearsal applies itself.`,
    );
  const migrationTool = normalizeMysqlMigrationTool(
    mysql.migrationTool,
    engine.id,
  );
  const migrationFormat = normalizeMysqlMigrationFormat(
    mysql.migrationFormat,
    engine.id,
  );
  return Object.freeze({
    /** Which engine of the MySQL family this block runs. */
    engine: engine.id,
    migrationDirectory: assertRelativePath(
      mysql.migrationDirectory,
      `${path}.migrationDirectory`,
    ),
    ...(migrationTool ? { migrationTool } : {}),
    ...(migrationFormat ? { migrationFormat } : {}),
    runtimeWorkdir: assertRelativePath(
      mysql.runtimeWorkdir ?? ".rehearsal/runtime",
      `${path}.runtimeWorkdir`,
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
