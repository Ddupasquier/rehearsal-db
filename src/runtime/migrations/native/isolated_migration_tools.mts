/**
 * Knex and TypeORM migrations are project JavaScript, so both run only in the
 * isolated worker and share one baseline, restore and plan shape. This is the one
 * place that says which history, toolchain and binding each of them uses on each
 * database.
 */
import type {
  AnyIsolatedMigrationTool,
  IsolatedMigrationTool,
  NativeMigrationTool,
} from "../../../project/configuration/configuration_migration_tool.mjs";
import { createHash } from "node:crypto";
import {
  KNEX_LEDGER_SQL,
  normalizeKnexMigrationLedger,
  parseKnexMigrationIdentity,
  readKnexMigrationInventory,
  verifyKnexMigrationLedger,
  type KnexMigrationEntry,
} from "./knex/knex_history.mjs";
import {
  verifyKnexBaselineHistory,
  type KnexBaselineHistory,
} from "./knex/knex_baseline_contract.mjs";
import {
  KNEX_MYSQL_LEDGER_SQL,
  parseKnexMysqlLedgerOutput,
} from "./knex/knex_mysql_history.mjs";
import { inspectKnexToolchain } from "./knex/knex_toolchain.mjs";
import { KNEX_WORKER_POLICY_SHA256 } from "./knex/knex_isolation_contract.mjs";
import {
  TYPEORM_LEDGER_SQL,
  TYPEORM_MIGRATION_FILE,
  normalizeTypeormMigrationLedger,
  parseTypeormMigrationIdentity,
  readTypeormMigrationInventory,
  verifyTypeormMigrationLedger,
  type TypeormMigrationEntry,
} from "./typeorm/typeorm_history.mjs";
import {
  typeormNativeBinding,
  verifyTypeormBaselineHistory,
  type TypeormBaselineHistory,
} from "./typeorm/typeorm_baseline_contract.mjs";
import {
  TYPEORM_MYSQL_LEDGER_SQL,
  parseTypeormMysqlLedgerOutput,
} from "./typeorm/typeorm_mysql_history.mjs";
import { inspectTypeormToolchain } from "./typeorm/typeorm_toolchain.mjs";
import { TYPEORM_WORKER_POLICY_SHA256 } from "./typeorm/typeorm_isolation_contract.mjs";
import {
  parseNativeMigrationBinding,
  type KnexMigrationBinding,
  type TypeormMigrationBinding,
} from "./native_migration_contract.mjs";

export type IsolatedToolKind = IsolatedMigrationTool["kind"];
/** The databases an isolated tool is qualified for. */
export type IsolatedProvider = "postgresql" | "mysql" | "mariadb";
export type IsolatedMigrationEntry = KnexMigrationEntry | TypeormMigrationEntry;
export type IsolatedMigrationBinding =
  KnexMigrationBinding | TypeormMigrationBinding;
export type IsolatedBaselineHistory =
  KnexBaselineHistory | TypeormBaselineHistory;
export interface IsolatedCodeFile {
  readonly filename: string;
  readonly fileSha256: string;
  readonly bytes: number;
}
export interface IsolatedInventory {
  readonly entries: readonly IsolatedMigrationEntry[];
  readonly files: readonly IsolatedCodeFile[];
  readonly bundleSha256: string;
  readonly historicalFileChecksums: "unavailable";
}
export interface IsolatedToolchain {
  readonly sha256: string;
  readonly links: readonly Readonly<{ path: string; text: string }>[];
}

export interface IsolatedToolProfile {
  readonly kind: IsolatedToolKind;
  /** The database the ledger query, toolchain and binding below are for. */
  readonly provider: IsolatedProvider;
  /** The tool's name in messages. */
  readonly label: "Knex" | "TypeORM";
  readonly formatVersion: 5 | 8 | 10 | 11;
  readonly historyKey: "knexHistory" | "typeormHistory";
  readonly ledgerSql: string;
  readonly ledgerTable: string;
  /** What the ledger query printed, as the rows `normalizeLedger` takes. */
  ledgerRows(output: string): unknown;
  readonly isolationPolicySha256: string;
  /** A top-level migration module in the baseline bundle. */
  readonly migrationFile: RegExp;
  readInventory(
    directory: URL,
    options?: { onBytes?: (name: string, bytes: Buffer) => void },
  ): Promise<IsolatedInventory>;
  normalizeLedger(rows: unknown): readonly unknown[];
  verifyLedger(options: {
    rows: unknown;
    entries: readonly IsolatedMigrationEntry[];
  }): readonly unknown[];
  parseIdentity(value: unknown): { kind: IsolatedToolKind; name: string };
  verifyBaselineHistory(options: {
    binding: unknown;
    history: unknown;
    cutoff: unknown;
    migrations: Readonly<Record<string, { sha256: string }>>;
    historySha256: string;
  }): IsolatedBaselineHistory;
  inspectToolchain(options: {
    projectRoot: string;
    tool: AnyIsolatedMigrationTool;
    onBytes?: (path: string, bytes: Buffer) => Promise<void> | void;
  }): Promise<IsolatedToolchain>;
  binding(options: {
    tool: AnyIsolatedMigrationTool;
    codeFiles: readonly IsolatedCodeFile[];
    toolchainSha256: string;
  }): IsolatedMigrationBinding;
}

/** A PostgreSQL ledger query prints one JSON array. */
const jsonLedgerRows = (output: string): unknown => JSON.parse(output);

const KNEX: IsolatedToolProfile = Object.freeze<IsolatedToolProfile>({
  kind: "knex",
  provider: "postgresql",
  label: "Knex",
  formatVersion: 5,
  historyKey: "knexHistory",
  ledgerSql: KNEX_LEDGER_SQL,
  ledgerTable: "public.knex_migrations",
  ledgerRows: jsonLedgerRows,
  isolationPolicySha256: KNEX_WORKER_POLICY_SHA256,
  migrationFile: /^[A-Za-z0-9][A-Za-z0-9_-]{0,185}\.cjs$/u,
  readInventory: readKnexMigrationInventory,
  normalizeLedger: normalizeKnexMigrationLedger,
  verifyLedger: ({ rows, entries }) =>
    verifyKnexMigrationLedger({
      rows,
      entries: entries as readonly KnexMigrationEntry[],
    }),
  parseIdentity: parseKnexMigrationIdentity,
  verifyBaselineHistory: verifyKnexBaselineHistory,
  inspectToolchain: ({ projectRoot, tool, onBytes }) => {
    if (tool.kind !== "knex" || tool.driver === "mysql2") throw mismatch();
    return inspectKnexToolchain({
      projectRoot,
      tool,
      ...(onBytes ? { onBytes } : {}),
    });
  },
  binding: ({ tool, codeFiles, toolchainSha256 }) => {
    if (tool.kind !== "knex" || tool.driver === "mysql2") throw mismatch();
    return parseNativeMigrationBinding({
      schemaVersion: 1,
      kind: "knex",
      version: "3.3.0",
      driver: "pg",
      driverVersion: "8.23.1",
      provider: "postgresql",
      bundleSha256: createHash("sha256")
        .update(JSON.stringify(codeFiles))
        .digest("hex"),
      codeFiles,
      toolchainSha256,
      isolationPolicySha256: KNEX_WORKER_POLICY_SHA256,
      historicalFileChecksums: "unavailable",
      ledger: { schema: "public", table: "knex_migrations" },
    }) as KnexMigrationBinding;
  },
});

/**
 * Knex on MySQL or MariaDB: the same code bundle, names and ledger checks as on
 * PostgreSQL, with `mysql2` as the driver and the ledger read through the engine's
 * own client.
 */
const knexMysqlProfile = (provider: "mysql" | "mariadb"): IsolatedToolProfile =>
  Object.freeze<IsolatedToolProfile>({
    ...KNEX,
    provider,
    formatVersion: 10,
    ledgerSql: KNEX_MYSQL_LEDGER_SQL,
    ledgerTable: "knex_migrations",
    ledgerRows: parseKnexMysqlLedgerOutput,
    inspectToolchain: ({ projectRoot, tool, onBytes }) => {
      if (tool.kind !== "knex" || tool.driver !== "mysql2") throw mismatch();
      return inspectKnexToolchain({
        projectRoot,
        tool,
        ...(onBytes ? { onBytes } : {}),
      });
    },
    binding: ({ tool, codeFiles, toolchainSha256 }) => {
      if (tool.kind !== "knex" || tool.driver !== "mysql2") throw mismatch();
      return parseNativeMigrationBinding({
        schemaVersion: 1,
        kind: "knex",
        version: "3.3.0",
        driver: "mysql2",
        driverVersion: "3.25.0",
        provider,
        bundleSha256: createHash("sha256")
          .update(JSON.stringify(codeFiles))
          .digest("hex"),
        codeFiles,
        toolchainSha256,
        isolationPolicySha256: KNEX_WORKER_POLICY_SHA256,
        historicalFileChecksums: "unavailable",
        ledger: { table: "knex_migrations" },
      }) as KnexMigrationBinding;
    },
  });
const KNEX_MYSQL = knexMysqlProfile("mysql"),
  KNEX_MARIADB = knexMysqlProfile("mariadb");

const TYPEORM: IsolatedToolProfile = Object.freeze<IsolatedToolProfile>({
  kind: "typeorm",
  provider: "postgresql",
  label: "TypeORM",
  formatVersion: 8,
  historyKey: "typeormHistory",
  ledgerSql: TYPEORM_LEDGER_SQL,
  ledgerTable: "public.migrations",
  ledgerRows: jsonLedgerRows,
  isolationPolicySha256: TYPEORM_WORKER_POLICY_SHA256,
  migrationFile: TYPEORM_MIGRATION_FILE,
  readInventory: readTypeormMigrationInventory,
  normalizeLedger: normalizeTypeormMigrationLedger,
  verifyLedger: ({ rows, entries }) =>
    verifyTypeormMigrationLedger({
      rows,
      entries: entries as readonly TypeormMigrationEntry[],
    }),
  parseIdentity: parseTypeormMigrationIdentity,
  verifyBaselineHistory: verifyTypeormBaselineHistory,
  inspectToolchain: ({ projectRoot, tool, onBytes }) => {
    if (tool.kind !== "typeorm" || tool.driver === "mysql2") throw mismatch();
    return inspectTypeormToolchain({
      projectRoot,
      tool,
      ...(onBytes ? { onBytes } : {}),
    });
  },
  binding: ({ tool, codeFiles, toolchainSha256 }) => {
    if (tool.kind !== "typeorm" || tool.driver === "mysql2") throw mismatch();
    return typeormNativeBinding({
      version: tool.version,
      codeFiles,
      toolchainSha256,
    });
  },
});

/**
 * TypeORM on MySQL or MariaDB: the same compiled bundle, names and ledger checks as
 * on PostgreSQL, with `mysql2` as the driver and the ledger read through the engine's
 * own client.
 */
const typeormMysqlProfile = (
  provider: "mysql" | "mariadb",
): IsolatedToolProfile =>
  Object.freeze<IsolatedToolProfile>({
    ...TYPEORM,
    provider,
    formatVersion: 11,
    ledgerSql: TYPEORM_MYSQL_LEDGER_SQL,
    ledgerTable: "migrations",
    ledgerRows: parseTypeormMysqlLedgerOutput,
    inspectToolchain: ({ projectRoot, tool, onBytes }) => {
      if (tool.kind !== "typeorm" || tool.driver !== "mysql2") throw mismatch();
      return inspectTypeormToolchain({
        projectRoot,
        tool,
        ...(onBytes ? { onBytes } : {}),
      });
    },
    binding: ({ tool, codeFiles, toolchainSha256 }) => {
      if (tool.kind !== "typeorm" || tool.driver !== "mysql2") throw mismatch();
      return typeormNativeBinding({
        version: tool.version,
        codeFiles,
        toolchainSha256,
        provider,
      });
    },
  });
const TYPEORM_MYSQL = typeormMysqlProfile("mysql"),
  TYPEORM_MARIADB = typeormMysqlProfile("mariadb");

const mismatch = () =>
  new Error("The isolated migration tool and its profile disagree.");
const unqualified = () =>
  new Error(
    "This isolated migration tool is not qualified for the selected database.",
  );

export const isIsolatedMigrationTool = (
  tool: NativeMigrationTool | null | undefined,
): tool is IsolatedMigrationTool =>
  tool?.kind === "knex" || tool?.kind === "typeorm";

export const isIsolatedToolKind = (kind: unknown): kind is IsolatedToolKind =>
  kind === "knex" || kind === "typeorm";

/**
 * The profile of one tool on one database, PostgreSQL unless named. Code that reads
 * only a baseline's code bundle and history may use any database's profile for the
 * tool: those members are the same on each.
 */
export const isolatedToolProfile = (
  kind: IsolatedToolKind,
  provider: IsolatedProvider = "postgresql",
): IsolatedToolProfile => {
  if (kind !== "knex" && kind !== "typeorm") throw unqualified();
  if (provider === "postgresql") return kind === "knex" ? KNEX : TYPEORM;
  if (provider === "mysql") return kind === "knex" ? KNEX_MYSQL : TYPEORM_MYSQL;
  if (provider === "mariadb")
    return kind === "knex" ? KNEX_MARIADB : TYPEORM_MARIADB;
  throw unqualified();
};

/**
 * The isolated tool a baseline format version belongs to, if any: 5 and 10 are Knex
 * and 8 and 11 are TypeORM, each on PostgreSQL and on MySQL or MariaDB. A format does
 * not say which of MySQL and MariaDB, so only what every database shares is returned.
 */
export const isolatedToolForFormat = (
  formatVersion: unknown,
): Pick<IsolatedToolProfile, "kind" | "label" | "historyKey"> | null =>
  formatVersion === 5 || formatVersion === 10
    ? KNEX
    : formatVersion === 8 || formatVersion === 11
      ? TYPEORM
      : null;

/**
 * The code files a baseline through the included migrations keeps: those modules,
 * every support file in a subfolder and, for TypeORM, the source maps and
 * declarations beside an included module, which start with its 13-digit timestamp.
 */
export const isolatedBaselineFiles = <F extends { readonly filename: string }>(
  profile: IsolatedToolProfile,
  files: readonly F[],
  included: ReadonlySet<string>,
): F[] => {
  const stamps = new Set([...included].map((name) => name.slice(0, 13)));
  return files.filter(
    ({ filename }) =>
      filename.includes("/") ||
      included.has(filename) ||
      (profile.kind === "typeorm" &&
        !profile.migrationFile.test(filename) &&
        stamps.has(filename.slice(0, 13))),
  );
};
