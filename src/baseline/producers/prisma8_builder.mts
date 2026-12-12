/** Preserve a fully applied Prisma 8 compiled app graph as a distinct format-7 baseline. */
import { createHash } from "node:crypto";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import type { MigrationCutoff } from "../../runtime/migrations/migration_identity.mjs";
import { sameMigrationCutoff } from "../../runtime/migrations/migration_identity.mjs";
import { readConfiguredPrisma8Source } from "../../runtime/migrations/native/prisma8_source.mjs";
import {
  assertCompletePrisma8Ledger,
  verifyPrisma8Ledger,
} from "./prisma8_ledger.mjs";
import { prisma8FileReceipts } from "./prisma8_baseline_contract.mjs";
import {
  createAndActivateBaseline,
  createBaselineGenerationId,
  type BaselineStorageAsset,
} from "../artifact.mjs";
export const createPrisma8Baseline = async ({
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
  if (
    loaded.config.postgresql?.migrationTool?.kind !== "prisma8" ||
    assets.length ||
    loaded.config.preparation
  )
    throw new Error(
      "Prisma 8 baseline requires explicit PostgreSQL configuration and reviewed local records/ledger; hosted preparation and Storage are not qualified.",
    );
  const source = await readConfiguredPrisma8Source(loaded);
  const history = assertCompletePrisma8Ledger(
    verifyPrisma8Ledger({
      value: ledger,
      entries: source.entries,
      profileHash: source.binding.profileHash,
    }),
    source.entries.length,
  );
  if (!sameMigrationCutoff(cutoff, source.entries.at(-1)!.nativeIdentity))
    throw new Error(
      "Prisma 8 baseline requires the exact fully applied native graph cutoff.",
    );
  const metadata = {
    migrationCutoff: cutoff,
    migrationHistorySha256: createHash("sha256")
      .update(JSON.stringify({ binding: source.binding, history }))
      .digest("hex"),
    sanitizationPolicySha256: createHash("sha256")
      .update(policyBytes)
      .digest("hex"),
    nativeMigrations: source.binding,
    prisma8History: {
      schemaVersion: 1 as const,
      entries: source.entries,
      sourceLedger: history,
      files: prisma8FileReceipts(source.files),
    },
  };
  const baseline = await createAndActivateBaseline({
    artifactRoot: loaded.paths.artifactDirectory,
    generationId: createBaselineGenerationId(),
    records,
    expectedTables,
    assets,
    metadata,
    prisma8Files: source.files,
  });
  return {
    generationId: baseline.generationId,
    migrationCutoff: cutoff,
    migrationCount: source.entries.length,
    rowCount: baseline.rowCount,
    tableCount: Object.keys(baseline.tableCounts).length,
  };
};
