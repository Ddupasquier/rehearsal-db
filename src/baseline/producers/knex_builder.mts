/**
 * A Knex or TypeORM baseline keeps the migrations its ledger records as applied,
 * plus every support file. A TypeORM module's top-level source maps and declarations
 * go with it: a pending module's stay out with the module. On MySQL or MariaDB the
 * baseline also records the engine and the server settings its rows were made under.
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import {
  isIsolatedMigrationTool,
  isolatedBaselineFiles,
  isolatedToolProfile,
} from "../../runtime/migrations/native/isolated_migration_tools.mjs";
import { isolatedToolLabel } from "../../runtime/migrations/native/isolated_worker_label.mjs";
import { mysqlEngine } from "../../targets/mysql/mysql_server.mjs";
import {
  createAndActivateBaseline,
  createBaselineGenerationId,
  type BaselineStorageAsset,
} from "../artifact.mjs";
import type { MigrationCutoff } from "../../runtime/migrations/migration_identity.mjs";

export const createIsolatedBaseline = async ({
  loaded,
  records,
  ledger,
  policyBytes,
  cutoff,
  expectedTables,
  assets,
}: {
  loaded: Awaited<ReturnType<typeof loadRehearsalConfig>>;
  records: AsyncIterable<unknown>;
  ledger: unknown;
  policyBytes: Buffer;
  cutoff: MigrationCutoff;
  expectedTables: string[];
  assets: BaselineStorageAsset[];
}) => {
  // config.mysql holds the MySQL-family block for both MySQL and MariaDB.
  const mysql = loaded.config.mysql;
  const engine = mysql ? mysqlEngine(mysql.engine) : null;
  const postgresqlTool = loaded.config.postgresql?.migrationTool;
  const tool =
    mysql?.migrationTool ??
    (isIsolatedMigrationTool(postgresqlTool) ? postgresqlTool : undefined);
  const label = isolatedToolLabel(tool);
  if (!tool || assets.length || loaded.config.preparation)
    throw new Error(
      `${label} baseline requires reviewed ${engine?.label ?? "PostgreSQL"} records and native ledger; hosted preparation/Storage are unsupported.`,
    );
  const profile = isolatedToolProfile(tool.kind, engine?.id ?? "postgresql");
  const contents = new Map<string, Buffer>();
  const inventory = await profile.readInventory(
    pathToFileURL(`${loaded.paths.migrationDirectory}/`),
    {
      onBytes: (name, bytes) => {
        contents.set(name, bytes);
      },
    },
  );
  const history = profile.verifyLedger({
    rows: ledger,
    entries: inventory.entries,
  });
  // The ledger may stop before the newest files, as in a pull request that adds
  // migrations: the baseline holds the applied ones and the rest stay candidates.
  // Refuse before any rows or artifact writes.
  const applied = inventory.entries.slice(0, history.length);
  if (!applied.length)
    throw new Error(
      `${label} baseline requires a ledger that records at least one applied migration.`,
    );
  if (profile.parseIdentity(cutoff).name !== applied.at(-1)!.filename)
    throw new Error(
      `${label} baseline cutoff must be ${applied.at(-1)!.filename}, the last migration the ledger records as applied; historical checksums remain unavailable.`,
    );
  // The code bundle as it reads without the pending migrations: the same receipts
  // and digest a directory holding only these files gives.
  const appliedNames = new Set(applied.map((x) => x.filename));
  const files = isolatedBaselineFiles(profile, inventory.files, appliedNames);
  const toolchain = await profile.inspectToolchain({
    projectRoot: loaded.projectRoot,
    tool,
  });
  const binding = profile.binding({
    tool,
    codeFiles: files,
    toolchainSha256: toolchain.sha256,
  });
  const baseline = await createAndActivateBaseline({
    artifactRoot: loaded.paths.artifactDirectory,
    generationId: createBaselineGenerationId(),
    records,
    expectedTables,
    assets,
    migrationFiles: applied.map((x) => ({
      filename: x.filename,
      fileSha256: x.fileSha256,
      content: new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(contents.get(x.filename)!),
    })),
    migrationSupportFiles: files
      .filter((x) => !appliedNames.has(x.filename))
      .map((x) => ({
        filename: x.filename,
        fileSha256: x.fileSha256,
        content: contents.get(x.filename)!,
      })),
    metadata: {
      migrationCutoff: cutoff,
      migrationHistorySha256: createHash("sha256")
        .update(JSON.stringify({ binding, history }))
        .digest("hex"),
      sanitizationPolicySha256: createHash("sha256")
        .update(policyBytes)
        .digest("hex"),
      nativeMigrations: binding,
      ...(mysql && engine
        ? {
            mysql: {
              engine: engine.id,
              version: engine.version,
              sqlMode: mysql.sqlMode,
              collation: mysql.collation,
            },
          }
        : {}),
      [profile.historyKey]: {
        schemaVersion: 1,
        entries: applied,
        files,
        sourceLedger: history,
        historicalFileChecksums: "unavailable",
      },
    },
  });
  return {
    historicalFileChecksums: "unavailable" as const,
    generationId: baseline.generationId,
    migrationCutoff: cutoff,
    migrationCount: applied.length,
    rowCount: baseline.rowCount,
    tableCount: Object.keys(baseline.tableCounts).length,
  };
};

/** Knex's name for the shared isolated builder. */
export const createKnexBaseline = createIsolatedBaseline;
