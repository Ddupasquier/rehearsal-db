/** A Knex baseline keeps the migrations its ledger records as applied, plus every support file. */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import {
  readKnexMigrationInventory,
  verifyKnexMigrationLedger,
  parseKnexMigrationIdentity,
  type KnexCodeFile,
} from "../../runtime/migrations/native/knex/knex_history.mjs";
import { inspectKnexToolchain } from "../../runtime/migrations/native/knex/knex_toolchain.mjs";
import { KNEX_WORKER_POLICY_SHA256 } from "../../runtime/migrations/native/knex/knex_isolation_contract.mjs";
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

export const createKnexBaseline = async ({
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
  if (tool?.kind !== "knex" || assets.length || loaded.config.preparation)
    throw new Error(
      "Knex baseline requires reviewed PostgreSQL records and native ledger; hosted preparation/Storage are unsupported.",
    );
  const contents = new Map<string, Buffer>();
  const inventory = await readKnexMigrationInventory(
    pathToFileURL(`${loaded.paths.migrationDirectory}/`),
    {
      onBytes: (name, bytes) => {
        contents.set(name, bytes);
      },
    },
  );
  const history = verifyKnexMigrationLedger({
    rows: ledger,
    entries: inventory.entries,
  });
  // The ledger may stop before the newest files, as in a pull request that adds
  // migrations: the baseline holds the applied ones and the rest stay candidates.
  // Refuse before any rows or artifact writes.
  const applied = inventory.entries.slice(0, history.length);
  if (!applied.length)
    throw new Error(
      "Knex baseline requires a ledger that records at least one applied migration.",
    );
  if (parseKnexMigrationIdentity(cutoff).name !== applied.at(-1)!.filename)
    throw new Error(
      `Knex baseline cutoff must be ${applied.at(-1)!.filename}, the last migration the ledger records as applied; historical checksums remain unavailable.`,
    );
  // The code bundle as it reads without the pending migrations: the same receipts
  // and digest a directory holding only these files gives.
  const appliedNames = new Set(applied.map((x) => x.filename));
  const files = inventory.files.filter(
    (x) => x.filename.includes("/") || appliedNames.has(x.filename),
  );
  const toolchain = await inspectKnexToolchain({
    projectRoot: loaded.projectRoot,
    tool,
  });
  const binding = knexNativeBinding({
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
    migrationSupportFiles: inventory.files
      .filter((x) => x.filename.includes("/"))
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
      knexHistory: {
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
