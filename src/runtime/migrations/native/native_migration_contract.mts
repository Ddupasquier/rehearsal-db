/** Versioned exact native-tool binding, independent of filesystem/runtime execution. */
import type { PrismaNativeBinding } from "./prisma/prisma_history.mjs";
import { parseKnexCodeFiles, type KnexCodeFile } from "./knex/knex_history.mjs";
import {
  parseTypeormCodeFiles,
  type TypeormCodeFile,
} from "./typeorm/typeorm_history.mjs";
import {
  TYPEORM_VERSIONS,
  type TypeormVersion,
} from "../../../project/configuration/configuration_migration_tool.mjs";
import { createHash } from "node:crypto";

export interface PrismaMigrationBinding extends PrismaNativeBinding {
  readonly toolchainSha256: string;
}

export interface DrizzleMigrationBinding {
  readonly schemaVersion: 1;
  readonly kind: "drizzle";
  readonly kitVersion: "0.31.11";
  readonly ormVersion: "0.45.4";
  readonly driver: "pg";
  readonly driverVersion: "8.23.1";
  readonly journalVersion: "7";
  readonly dialect: "postgresql";
  readonly journalSha256: string;
  readonly toolchainSha256: string;
  readonly ledger: Readonly<{
    schema: "drizzle";
    table: "__drizzle_migrations";
  }>;
}
export interface Prisma8MigrationBinding {
  readonly schemaVersion: 1;
  readonly kind: "prisma8";
  readonly ormVersion: "8.0.0-rc.25";
  readonly provider: "postgresql";
  readonly contractSha256: string;
  readonly storageHash: string;
  readonly profileHash: string;
  readonly historySha256: string;
  readonly toolchainSha256: string;
}
interface KnexBindingFields {
  readonly schemaVersion: 1;
  readonly kind: "knex";
  readonly version: "3.3.0";
  readonly bundleSha256: string;
  readonly toolchainSha256: string;
  readonly isolationPolicySha256: string;
  readonly historicalFileChecksums: "unavailable";
  readonly codeFiles: readonly KnexCodeFile[];
}
export interface KnexPostgresqlMigrationBinding extends KnexBindingFields {
  readonly driver: "pg";
  readonly driverVersion: "8.23.1";
  readonly provider: "postgresql";
  readonly ledger: Readonly<{ schema: "public"; table: "knex_migrations" }>;
}
/**
 * Knex through `mysql2`, for the engine the binding names. Neither engine has schemas
 * inside a database, so the ledger is a table of the sandbox's one database.
 */
export interface KnexMysqlMigrationBinding extends KnexBindingFields {
  readonly driver: "mysql2";
  readonly driverVersion: "3.25.0";
  readonly provider: "mysql" | "mariadb";
  readonly ledger: Readonly<{ table: "knex_migrations" }>;
}
export type KnexMigrationBinding =
  KnexPostgresqlMigrationBinding | KnexMysqlMigrationBinding;
interface TypeormBindingFields {
  readonly schemaVersion: 1;
  readonly kind: "typeorm";
  readonly version: TypeormVersion;
  readonly bundleSha256: string;
  readonly toolchainSha256: string;
  readonly isolationPolicySha256: string;
  readonly historicalFileChecksums: "unavailable";
  readonly codeFiles: readonly TypeormCodeFile[];
}
export interface TypeormPostgresqlMigrationBinding extends TypeormBindingFields {
  readonly driver: "pg";
  readonly driverVersion: "8.23.1";
  readonly provider: "postgresql";
  readonly ledger: Readonly<{ schema: "public"; table: "migrations" }>;
}
/**
 * TypeORM through `mysql2`, for the engine the binding names: its ledger is a table
 * of the sandbox's one database, as Knex's is there.
 */
export interface TypeormMysqlMigrationBinding extends TypeormBindingFields {
  readonly driver: "mysql2";
  readonly driverVersion: "3.25.0";
  readonly provider: "mysql" | "mariadb";
  readonly ledger: Readonly<{ table: "migrations" }>;
}
export type TypeormMigrationBinding =
  TypeormPostgresqlMigrationBinding | TypeormMysqlMigrationBinding;
export type NativeMigrationBinding =
  | PrismaMigrationBinding
  | DrizzleMigrationBinding
  | Prisma8MigrationBinding
  | KnexMigrationBinding
  | TypeormMigrationBinding;

export const parseNativeMigrationBinding = (
  value: unknown,
): NativeMigrationBinding => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Native migration binding is missing or invalid.");
  const x = value as Record<string, unknown>;
  if (x.kind === "prisma8") {
    const hashes = [
      "contractSha256",
      "storageHash",
      "profileHash",
      "historySha256",
      "toolchainSha256",
    ] as const;
    const keys = ["schemaVersion", "kind", "ormVersion", "provider", ...hashes];
    if (
      Object.keys(x).length !== keys.length ||
      Object.keys(x).some((key) => !keys.includes(key)) ||
      x.schemaVersion !== 1 ||
      x.ormVersion !== "8.0.0-rc.25" ||
      x.provider !== "postgresql" ||
      hashes.some(
        (key) =>
          typeof x[key] !== "string" ||
          !/^[a-f0-9]{64}$/u.test(x[key] as string),
      )
    )
      throw new Error(
        "Native migration binding is missing, invalid or unsupported.",
      );
    return Object.freeze({
      schemaVersion: 1,
      kind: "prisma8",
      ormVersion: "8.0.0-rc.25",
      provider: "postgresql",
      contractSha256: x.contractSha256 as string,
      storageHash: x.storageHash as string,
      profileHash: x.profileHash as string,
      historySha256: x.historySha256 as string,
      toolchainSha256: x.toolchainSha256 as string,
    });
  }
  if (x.kind === "knex") {
    const keys = [
      "schemaVersion",
      "kind",
      "version",
      "driver",
      "driverVersion",
      "provider",
      "bundleSha256",
      "toolchainSha256",
      "isolationPolicySha256",
      "historicalFileChecksums",
      "ledger",
      "codeFiles",
    ];
    const ledger = x.ledger as Record<string, unknown> | undefined;
    // `mysql2` serves MySQL and MariaDB; `pg` serves PostgreSQL. Nothing else pairs.
    const mysqlProvider =
      x.provider === "mysql" || x.provider === "mariadb" ? x.provider : null;
    if (
      Object.keys(x).length !== keys.length ||
      Object.keys(x).some((k) => !keys.includes(k)) ||
      x.schemaVersion !== 1 ||
      x.version !== "3.3.0" ||
      (mysqlProvider
        ? x.driver !== "mysql2" || x.driverVersion !== "3.25.0"
        : x.driver !== "pg" ||
          x.driverVersion !== "8.23.1" ||
          x.provider !== "postgresql") ||
      x.historicalFileChecksums !== "unavailable" ||
      ![x.bundleSha256, x.toolchainSha256, x.isolationPolicySha256].every(
        (s) => typeof s === "string" && /^[a-f0-9]{64}$/u.test(s),
      ) ||
      !ledger ||
      typeof ledger !== "object" ||
      Array.isArray(ledger) ||
      Object.keys(ledger).length !== (mysqlProvider ? 1 : 2) ||
      (!mysqlProvider && ledger.schema !== "public") ||
      ledger.table !== "knex_migrations"
    )
      throw new Error("Native Knex binding is invalid or unsupported.");
    const codeFiles = Object.freeze(parseKnexCodeFiles(x.codeFiles));
    if (
      createHash("sha256").update(JSON.stringify(codeFiles)).digest("hex") !==
      x.bundleSha256
    )
      throw new Error("Knex code bundle binding is inconsistent.");
    const fields = {
      bundleSha256: x.bundleSha256 as string,
      toolchainSha256: x.toolchainSha256 as string,
      isolationPolicySha256: x.isolationPolicySha256 as string,
      historicalFileChecksums: "unavailable",
      codeFiles,
    } as const;
    // Key order is part of what a baseline's history digest covers.
    return mysqlProvider
      ? Object.freeze({
          schemaVersion: 1,
          kind: "knex",
          version: "3.3.0",
          driver: "mysql2",
          driverVersion: "3.25.0",
          provider: mysqlProvider,
          ...fields,
          ledger: Object.freeze({ table: "knex_migrations" }),
        })
      : Object.freeze({
          schemaVersion: 1,
          kind: "knex",
          version: "3.3.0",
          driver: "pg",
          driverVersion: "8.23.1",
          provider: "postgresql",
          ...fields,
          ledger: Object.freeze({ schema: "public", table: "knex_migrations" }),
        });
  }
  if (x.kind === "typeorm") {
    const keys = [
      "schemaVersion",
      "kind",
      "version",
      "driver",
      "driverVersion",
      "provider",
      "bundleSha256",
      "toolchainSha256",
      "isolationPolicySha256",
      "historicalFileChecksums",
      "ledger",
      "codeFiles",
    ];
    const ledger = x.ledger as Record<string, unknown> | undefined;
    const version = TYPEORM_VERSIONS.find((v) => v === x.version);
    // As for Knex: `mysql2` serves MySQL and MariaDB, and `pg` serves PostgreSQL.
    const mysqlProvider =
      x.provider === "mysql" || x.provider === "mariadb" ? x.provider : null;
    if (
      Object.keys(x).length !== keys.length ||
      Object.keys(x).some((k) => !keys.includes(k)) ||
      x.schemaVersion !== 1 ||
      !version ||
      (mysqlProvider
        ? x.driver !== "mysql2" || x.driverVersion !== "3.25.0"
        : x.driver !== "pg" ||
          x.driverVersion !== "8.23.1" ||
          x.provider !== "postgresql") ||
      x.historicalFileChecksums !== "unavailable" ||
      ![x.bundleSha256, x.toolchainSha256, x.isolationPolicySha256].every(
        (s) => typeof s === "string" && /^[a-f0-9]{64}$/u.test(s),
      ) ||
      !ledger ||
      typeof ledger !== "object" ||
      Array.isArray(ledger) ||
      Object.keys(ledger).length !== (mysqlProvider ? 1 : 2) ||
      (!mysqlProvider && ledger.schema !== "public") ||
      ledger.table !== "migrations"
    )
      throw new Error("Native TypeORM binding is invalid or unsupported.");
    const codeFiles = Object.freeze(parseTypeormCodeFiles(x.codeFiles));
    if (
      createHash("sha256").update(JSON.stringify(codeFiles)).digest("hex") !==
      x.bundleSha256
    )
      throw new Error("TypeORM code bundle binding is inconsistent.");
    const fields = {
      bundleSha256: x.bundleSha256 as string,
      toolchainSha256: x.toolchainSha256 as string,
      isolationPolicySha256: x.isolationPolicySha256 as string,
      historicalFileChecksums: "unavailable",
      codeFiles,
    } as const;
    // Key order is part of what a baseline's history digest covers.
    return mysqlProvider
      ? Object.freeze({
          schemaVersion: 1,
          kind: "typeorm",
          version,
          driver: "mysql2",
          driverVersion: "3.25.0",
          provider: mysqlProvider,
          ...fields,
          ledger: Object.freeze({ table: "migrations" }),
        })
      : Object.freeze({
          schemaVersion: 1,
          kind: "typeorm",
          version,
          driver: "pg",
          driverVersion: "8.23.1",
          provider: "postgresql",
          ...fields,
          ledger: Object.freeze({ schema: "public", table: "migrations" }),
        });
  }
  if (x.kind === "drizzle") {
    const keys = [
      "schemaVersion",
      "kind",
      "kitVersion",
      "ormVersion",
      "driver",
      "driverVersion",
      "journalVersion",
      "dialect",
      "journalSha256",
      "toolchainSha256",
      "ledger",
    ];
    const ledger = x.ledger as Record<string, unknown> | undefined;
    if (
      Object.keys(x).length !== keys.length ||
      Object.keys(x).some((key) => !keys.includes(key)) ||
      x.schemaVersion !== 1 ||
      x.kitVersion !== "0.31.11" ||
      x.ormVersion !== "0.45.4" ||
      x.driver !== "pg" ||
      x.driverVersion !== "8.23.1" ||
      x.journalVersion !== "7" ||
      x.dialect !== "postgresql" ||
      typeof x.journalSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(x.journalSha256) ||
      typeof x.toolchainSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(x.toolchainSha256) ||
      !ledger ||
      typeof ledger !== "object" ||
      Array.isArray(ledger) ||
      Object.keys(ledger).length !== 2 ||
      ledger.schema !== "drizzle" ||
      ledger.table !== "__drizzle_migrations"
    )
      throw new Error(
        "Native migration binding is missing, invalid or unsupported.",
      );
    return Object.freeze({
      schemaVersion: 1,
      kind: "drizzle",
      kitVersion: "0.31.11",
      ormVersion: "0.45.4",
      driver: "pg",
      driverVersion: "8.23.1",
      journalVersion: "7",
      dialect: "postgresql",
      journalSha256: x.journalSha256,
      toolchainSha256: x.toolchainSha256,
      ledger: Object.freeze({
        schema: "drizzle",
        table: "__drizzle_migrations",
      }),
    });
  }
  const keys = [
    "schemaVersion",
    "kind",
    "version",
    "provider",
    "lockSha256",
    "toolchainSha256",
  ];
  if (
    Object.keys(x).length !== keys.length ||
    Object.keys(x).some((key) => !keys.includes(key)) ||
    x.schemaVersion !== 1 ||
    x.kind !== "prisma" ||
    x.version !== "7.10.1" ||
    x.provider !== "postgresql" ||
    typeof x.lockSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(x.lockSha256) ||
    typeof x.toolchainSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(x.toolchainSha256)
  )
    throw new Error(
      "Native migration binding is missing, invalid or unsupported.",
    );
  return Object.freeze({
    schemaVersion: 1,
    kind: "prisma",
    version: "7.10.1",
    provider: "postgresql",
    lockSha256: x.lockSha256,
    toolchainSha256: x.toolchainSha256,
  });
};

export const sameNativeMigrationBinding = (
  a: NativeMigrationBinding,
  b: NativeMigrationBinding,
) =>
  JSON.stringify(parseNativeMigrationBinding(a)) ===
  JSON.stringify(parseNativeMigrationBinding(b));

/** Exact native input/copy identity, independent of installed platform bytes.
 * Drizzle append compatibility instead uses the ordered semantic prefix in restore;
 * a historical producer journal SHA must not equal an appended current journal SHA.
 */
export const sameNativeMigrationHistory = (
  a:
    | PrismaNativeBinding
    | DrizzleMigrationBinding
    | Prisma8MigrationBinding
    | KnexMigrationBinding
    | TypeormMigrationBinding,
  b:
    | PrismaNativeBinding
    | DrizzleMigrationBinding
    | Prisma8MigrationBinding
    | KnexMigrationBinding
    | TypeormMigrationBinding,
) => {
  if (a.kind === "typeorm" || b.kind === "typeorm")
    return (
      a.kind === "typeorm" &&
      b.kind === "typeorm" &&
      a.version === b.version &&
      a.driver === b.driver &&
      a.driverVersion === b.driverVersion &&
      a.provider === b.provider &&
      a.bundleSha256 === b.bundleSha256 &&
      a.isolationPolicySha256 === b.isolationPolicySha256
    );
  if (a.kind !== b.kind) return false;
  if (a.kind === "prisma8" && b.kind === "prisma8")
    return (
      a.ormVersion === b.ormVersion &&
      a.provider === b.provider &&
      a.contractSha256 === b.contractSha256 &&
      a.storageHash === b.storageHash &&
      a.profileHash === b.profileHash &&
      a.historySha256 === b.historySha256
    );
  if (a.kind === "knex" && b.kind === "knex")
    return (
      a.version === b.version &&
      a.driver === b.driver &&
      a.driverVersion === b.driverVersion &&
      a.provider === b.provider &&
      a.bundleSha256 === b.bundleSha256 &&
      a.isolationPolicySha256 === b.isolationPolicySha256
    );
  if (a.kind === "drizzle" && b.kind === "drizzle")
    return (
      a.kitVersion === b.kitVersion &&
      a.ormVersion === b.ormVersion &&
      a.driver === b.driver &&
      a.driverVersion === b.driverVersion &&
      a.dialect === b.dialect &&
      a.journalVersion === b.journalVersion &&
      a.journalSha256 === b.journalSha256
    );
  return (
    a.kind === "prisma" &&
    b.kind === "prisma" &&
    a.version === b.version &&
    a.provider === b.provider &&
    a.lockSha256 === b.lockSha256
  );
};
