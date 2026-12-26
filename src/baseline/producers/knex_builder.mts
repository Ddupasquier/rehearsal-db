/**
 * A Knex or TypeORM baseline keeps the migrations its ledger records as applied,
 * plus every support file. A TypeORM module's top-level source maps and declarations
 * go with it: a pending module's stay out with the module.
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import type { KnexCodeFile } from "../../runtime/migrations/native/knex/knex_history.mjs";
import { KNEX_WORKER_POLICY_SHA256 } from "../../runtime/migrations/native/knex/knex_isolation_contract.mjs";
import {
  isIsolatedMigrationTool,
  isolatedToolProfile,
} from "../../runtime/migrations/native/isolated_migration_tools.mjs";
import { parseNativeMigrationBinding } from "../../runtime/migrations/native/native_migration_contract.mjs";
import {
  createAndActivateBaseline,
  createBaselineGenerationId,
  type BaselineStorageAsset,
} from "../artifact.mjs";
import type { MigrationCutoff } from "../../runtime/migrations/migration_identity.mjs";

/** The reviewed Knex binding for one exact code bundle and installed toolchain. */
export const knexNativeBinding = ({
  codeFiles,
  toolchainSha256,
}: {
  codeFiles: readonly KnexCodeFile[];
  toolchainSha256: string;
}) =>
  parseNativeMigrationBinding({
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
  });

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
  const tool = loaded.config.postgresql?.migrationTool;
  const label = tool?.kind === "typeorm" ? "TypeORM" : "Knex";
  if (
    !isIsolatedMigrationTool(tool) ||
    assets.length ||
    loaded.config.preparation
  )
    throw new Error(
      `${label} baseline requires reviewed PostgreSQL records and native ledger; hosted preparation/Storage are unsupported.`,
    );
  const profile = isolatedToolProfile(tool.kind);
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
  // A TypeORM companion starts with its module's 13-digit timestamp.
  const appliedStamps = new Set(applied.map((x) => x.filename.slice(0, 13)));
  const companion = (name: string) =>
    tool.kind === "typeorm" &&
    !name.includes("/") &&
    !profile.migrationFile.test(name) &&
    appliedStamps.has(name.slice(0, 13));
  const files = inventory.files.filter(
    (x) =>
      x.filename.includes("/") ||
      appliedNames.has(x.filename) ||
      companion(x.filename),
  );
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
