/** Explicit, version-qualified native migration tool selection; never executes project config. */
import {
  assertKnownKeys,
  assertPlainObject,
  assertRelativePath,
} from "./configuration_validation.mjs";

export interface PrismaMigrationTool {
  readonly kind: "prisma";
  readonly version: "7.10.1";
  readonly packageDirectory: string;
}

export interface Prisma8MigrationTool {
  readonly kind: "prisma8";
  readonly ormVersion: "8.0.0-rc.25";
  readonly packageDirectory: string;
  readonly postgresPackageDirectory: string;
  readonly contractFile: string;
}

export interface DrizzleMigrationTool {
  readonly kind: "drizzle";
  readonly kitVersion: "0.31.11";
  readonly ormVersion: "0.45.4";
  readonly driver: "pg";
  readonly driverVersion: "8.23.1";
  readonly packageDirectory: string;
  readonly ormPackageDirectory: string;
  readonly driverPackageDirectory: string;
}
export interface KnexMigrationTool {
  readonly kind: "knex";
  readonly version: "3.3.0";
  readonly driver: "pg";
  readonly driverVersion: "8.23.1";
  readonly packageDirectory: string;
  readonly driverPackageDirectory: string;
}
/** The TypeORM releases the isolated worker is qualified for. */
export const TYPEORM_VERSIONS = Object.freeze(["1.1.4", "0.3.31"] as const);
export type TypeormVersion = (typeof TYPEORM_VERSIONS)[number];
export interface TypeormMigrationTool {
  readonly kind: "typeorm";
  readonly version: TypeormVersion;
  readonly driver: "pg";
  readonly driverVersion: "8.23.1";
  readonly packageDirectory: string;
  readonly driverPackageDirectory: string;
}
/**
 * Knex on MySQL or MariaDB. Knex's `mysql2` client serves both engines; the block the
 * tool is configured under names the engine.
 */
export interface KnexMysqlMigrationTool {
  readonly kind: "knex";
  readonly version: "3.3.0";
  readonly driver: "mysql2";
  readonly driverVersion: "3.25.0";
  readonly packageDirectory: string;
  readonly driverPackageDirectory: string;
}
/**
 * TypeORM on MySQL or MariaDB, through `mysql2`. The block the tool is configured
 * under names the engine, and so the TypeORM driver type the worker selects.
 */
export interface TypeormMysqlMigrationTool {
  readonly kind: "typeorm";
  readonly version: TypeormVersion;
  readonly driver: "mysql2";
  readonly driverVersion: "3.25.0";
  readonly packageDirectory: string;
  readonly driverPackageDirectory: string;
}
/** The pinned tools `config.mysql` or `config.mariadb` may select. */
export type MysqlMigrationTool =
  KnexMysqlMigrationTool | TypeormMysqlMigrationTool;
/** Native tools whose migrations are project code, run only in the isolated worker. */
export type IsolatedMigrationTool = KnexMigrationTool | TypeormMigrationTool;
/** An isolated tool on any database it is qualified for. */
export type AnyIsolatedMigrationTool =
  IsolatedMigrationTool | MysqlMigrationTool;
export type NativeMigrationTool =
  | PrismaMigrationTool
  | Prisma8MigrationTool
  | DrizzleMigrationTool
  | KnexMigrationTool
  | TypeormMigrationTool;
const packagePath = (value: unknown, label: string) => {
  const path = assertRelativePath(value, label);
  if (path.length > 512 || /[\u0000-\u001f\u007f]/u.test(path))
    throw new Error("Native migration package path is unsafe.");
  return path;
};
/** A package folder the isolated worker copies: plain segments, never personal notes. */
const confinedPackagePath = (value: unknown, label: string, tool: string) => {
  const path = packagePath(value, label);
  if (
    path
      .split("/")
      .some(
        (p) =>
          !/^[A-Za-z0-9_@][A-Za-z0-9_@.-]{0,190}$/u.test(p) || p === "notes",
      )
  )
    throw new Error(
      `${tool} requires a confined explicit package path outside personal notes.`,
    );
  return path;
};
/**
 * The `migrationTool` of `config.mysql` or `config.mariadb`. Prisma and Drizzle files
 * are applied by Rehearsal there, so they belong in `migrationFormat`.
 */
export const normalizeMysqlMigrationTool = (
  value: unknown,
  block: "mysql" | "mariadb",
): MysqlMigrationTool | null => {
  if (value === undefined) return null;
  const path = `config.${block}.migrationTool`;
  const label = block === "mariadb" ? "MariaDB" : "MySQL";
  const tool = assertPlainObject(value, path);
  if (tool.kind === "prisma" || tool.kind === "drizzle")
    throw new Error(
      `${path}.kind ${JSON.stringify(tool.kind)} is not a tool Rehearsal runs on ${label}: it applies ${tool.kind === "prisma" ? "Prisma Migrate" : "Drizzle Kit"} files itself. Set config.${block}.migrationFormat: { kind: ${JSON.stringify(tool.kind)} } instead.`,
    );
  if (tool.kind !== "knex" && tool.kind !== "typeorm")
    throw new Error(
      `${path}.kind must be "knex" or "typeorm", the tools Rehearsal runs on ${label}.`,
    );
  assertKnownKeys(
    tool,
    [
      "kind",
      "version",
      "driver",
      "driverVersion",
      "packageDirectory",
      "driverPackageDirectory",
    ],
    path,
  );
  if (tool.kind === "typeorm") {
    const version = TYPEORM_VERSIONS.find((v) => v === tool.version);
    if (!version || tool.driver !== "mysql2" || tool.driverVersion !== "3.25.0")
      throw new Error(
        `Isolated TypeORM requires exact TypeORM 1.1.4 or 0.3.31 and mysql2 3.25.0 / ${label}.`,
      );
    return Object.freeze({
      kind: "typeorm",
      version,
      driver: "mysql2",
      driverVersion: "3.25.0",
      packageDirectory: confinedPackagePath(
        tool.packageDirectory,
        "migrationTool.packageDirectory",
        "TypeORM",
      ),
      driverPackageDirectory: confinedPackagePath(
        tool.driverPackageDirectory,
        "migrationTool.driverPackageDirectory",
        "TypeORM",
      ),
    });
  }
  if (
    tool.version !== "3.3.0" ||
    tool.driver !== "mysql2" ||
    tool.driverVersion !== "3.25.0"
  )
    throw new Error(
      `Isolated Knex requires exact Knex 3.3.0 and mysql2 3.25.0 / ${label}.`,
    );
  return Object.freeze({
    kind: "knex",
    version: "3.3.0",
    driver: "mysql2",
    driverVersion: "3.25.0",
    packageDirectory: confinedPackagePath(
      tool.packageDirectory,
      "migrationTool.packageDirectory",
      "Knex",
    ),
    driverPackageDirectory: confinedPackagePath(
      tool.driverPackageDirectory,
      "migrationTool.driverPackageDirectory",
      "Knex",
    ),
  });
};
export const normalizeMigrationTool = (
  value: unknown,
): NativeMigrationTool | null => {
  if (value === undefined) return null;
  const tool = assertPlainObject(value, "config.postgresql.migrationTool");
  if (tool.kind === "prisma8") {
    assertKnownKeys(
      tool,
      [
        "kind",
        "ormVersion",
        "packageDirectory",
        "postgresPackageDirectory",
        "contractFile",
      ],
      "config.postgresql.migrationTool",
    );
    if (tool.ormVersion !== "8.0.0-rc.25")
      throw new Error(
        "Prisma 8 requires explicitly pinned ORM toolchain and PostgreSQL packages 8.0.0-rc.25.",
      );
    const contractFile = packagePath(
      tool.contractFile,
      "migrationTool.contractFile",
    );
    if (!contractFile.endsWith(".json"))
      throw new Error(
        "Prisma 8 requires a compiled JSON contract; executable project configuration is not loaded.",
      );
    return Object.freeze({
      kind: "prisma8",
      ormVersion: "8.0.0-rc.25",
      packageDirectory: packagePath(
        tool.packageDirectory,
        "migrationTool.packageDirectory",
      ),
      postgresPackageDirectory: packagePath(
        tool.postgresPackageDirectory,
        "migrationTool.postgresPackageDirectory",
      ),
      contractFile,
    });
  }
  if (tool.kind === "knex") {
    assertKnownKeys(
      tool,
      [
        "kind",
        "version",
        "driver",
        "driverVersion",
        "packageDirectory",
        "driverPackageDirectory",
      ],
      "config.postgresql.migrationTool",
    );
    if (
      tool.version !== "3.3.0" ||
      tool.driver !== "pg" ||
      tool.driverVersion !== "8.23.1"
    )
      throw new Error(
        "Isolated Knex requires exact Knex 3.3.0 and pg 8.23.1 / PostgreSQL.",
      );
    return Object.freeze({
      kind: "knex",
      version: "3.3.0",
      driver: "pg",
      driverVersion: "8.23.1",
      packageDirectory: confinedPackagePath(
        tool.packageDirectory,
        "migrationTool.packageDirectory",
        "Knex",
      ),
      driverPackageDirectory: confinedPackagePath(
        tool.driverPackageDirectory,
        "migrationTool.driverPackageDirectory",
        "Knex",
      ),
    });
  }
  if (tool.kind === "typeorm") {
    assertKnownKeys(
      tool,
      [
        "kind",
        "version",
        "driver",
        "driverVersion",
        "packageDirectory",
        "driverPackageDirectory",
      ],
      "config.postgresql.migrationTool",
    );
    const version = TYPEORM_VERSIONS.find((v) => v === tool.version);
    if (!version || tool.driver !== "pg" || tool.driverVersion !== "8.23.1")
      throw new Error(
        "Isolated TypeORM requires exact TypeORM 1.1.4 or 0.3.31 and pg 8.23.1 / PostgreSQL.",
      );
    return Object.freeze({
      kind: "typeorm",
      version,
      driver: "pg",
      driverVersion: "8.23.1",
      packageDirectory: confinedPackagePath(
        tool.packageDirectory,
        "migrationTool.packageDirectory",
        "TypeORM",
      ),
      driverPackageDirectory: confinedPackagePath(
        tool.driverPackageDirectory,
        "migrationTool.driverPackageDirectory",
        "TypeORM",
      ),
    });
  }
  if (tool.kind === "drizzle") {
    assertKnownKeys(
      tool,
      [
        "kind",
        "kitVersion",
        "ormVersion",
        "driver",
        "driverVersion",
        "packageDirectory",
        "ormPackageDirectory",
        "driverPackageDirectory",
      ],
      "config.postgresql.migrationTool",
    );
    if (
      tool.kitVersion !== "0.31.11" ||
      tool.ormVersion !== "0.45.4" ||
      tool.driver !== "pg" ||
      tool.driverVersion !== "8.23.1"
    )
      throw new Error(
        "Drizzle requires explicitly pinned Kit 0.31.11, ORM 0.45.4 and pg 8.23.1 / PostgreSQL.",
      );
    return Object.freeze({
      kind: "drizzle",
      kitVersion: "0.31.11",
      ormVersion: "0.45.4",
      driver: "pg",
      driverVersion: "8.23.1",
      packageDirectory: packagePath(
        tool.packageDirectory,
        "migrationTool.packageDirectory",
      ),
      ormPackageDirectory: packagePath(
        tool.ormPackageDirectory,
        "migrationTool.ormPackageDirectory",
      ),
      driverPackageDirectory: packagePath(
        tool.driverPackageDirectory,
        "migrationTool.driverPackageDirectory",
      ),
    });
  }
  assertKnownKeys(
    tool,
    ["kind", "version", "packageDirectory"],
    "config.postgresql.migrationTool",
  );
  if (tool.kind !== "prisma" || tool.version !== "7.10.1")
    throw new Error(
      "Native migration support requires explicitly selected Prisma Migrate 7.10.1 / PostgreSQL.",
    );
  const packageDirectory = assertRelativePath(
    tool.packageDirectory,
    "config.postgresql.migrationTool.packageDirectory",
  );
  if (
    packageDirectory.length > 512 ||
    /[\u0000-\u001f\u007f]/u.test(packageDirectory)
  )
    throw new Error(
      "Native migration package directory must be a bounded path without control characters.",
    );
  return Object.freeze({
    kind: "prisma",
    version: "7.10.1",
    packageDirectory,
  });
};
