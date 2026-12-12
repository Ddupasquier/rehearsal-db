/** Preserve the applied entries of a native Drizzle journal without regenerating history. */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import {
  drizzleJournalPrefix,
  readDrizzleMigrationInventory,
  verifyDrizzleMigrationLedger,
} from "../../runtime/migrations/native/drizzle/drizzle_history.mjs";
import { inspectDrizzleToolchain } from "../../runtime/migrations/native/drizzle/drizzle_toolchain.mjs";
import { parseNativeMigrationBinding } from "../../runtime/migrations/native/native_migration_contract.mjs";
import {
  parseDrizzleMigrationIdentity,
  sameMigrationCutoff,
  type MigrationCutoff,
} from "../../runtime/migrations/migration_identity.mjs";
import {
  createAndActivateBaseline,
  createBaselineGenerationId,
  type BaselineStorageAsset,
} from "../artifact.mjs";
export const createDrizzleBaseline = async ({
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
  if (tool?.kind !== "drizzle" || assets.length || loaded.config.preparation)
    throw new Error(
      "Native Drizzle baseline requires explicit PostgreSQL configuration and reviewed records/ledger; hosted preparation and Storage are not qualified.",
    );
  const contents = new Map<string, Buffer>();
  const inventory = await readDrizzleMigrationInventory(
    pathToFileURL(`${loaded.paths.migrationDirectory}/`),
    {
      onBytes: (name, bytes) => {
        contents.set(name, bytes);
      },
    },
  );
  const history = verifyDrizzleMigrationLedger({
    rows: ledger,
    entries: inventory.entries,
  });
  // The ledger may stop before the journal does, as in a pull request that adds
  // entries: the baseline holds the applied entries and the rest stay candidates.
  // Refuse before consuming records or creating any artifact directory.
  const applied = inventory.entries.slice(0, history.length);
  const last = applied.at(-1)!;
  if (
    !sameMigrationCutoff(parseDrizzleMigrationIdentity(cutoff), {
      kind: "drizzle",
      idx: last.idx,
      when: last.when,
      tag: last.tag,
    })
  )
    throw new Error(
      `Drizzle baseline cutoff must be ${last.tag}, the last journal entry the ledger records as applied.`,
    );
  const toolchain = await inspectDrizzleToolchain({
    projectRoot: loaded.projectRoot,
    tool,
  });
  // The committed journal, exact, or cut to the applied entries when some are pending.
  const committed = contents.get("meta/_journal.json")!;
  const journal =
    applied.length === inventory.entries.length
      ? committed
      : drizzleJournalPrefix(committed, applied.length);
  const journalSha256 = createHash("sha256").update(journal).digest("hex");
  const binding = parseNativeMigrationBinding({
    ...inventory.binding,
    journalSha256,
    driver: "pg",
    driverVersion: "8.23.1",
    toolchainSha256: toolchain.sha256,
  });
  const drizzleHistory = {
    schemaVersion: 1 as const,
    entries: applied,
    sourceLedger: history,
    journal: {
      path: "meta/_journal.json" as const,
      sha256: journalSha256,
      bytes: journal.length,
    },
  };
  const baseline = await createAndActivateBaseline({
    artifactRoot: loaded.paths.artifactDirectory,
    generationId: createBaselineGenerationId(),
    records,
    expectedTables,
    assets,
    migrationJournal: journal,
    migrationFiles: applied.map((entry) => ({
      filename: entry.filename,
      fileSha256: entry.hash,
      content: new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(contents.get(entry.filename)!),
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
      drizzleHistory,
    },
  });
  return {
    generationId: baseline.generationId,
    migrationCutoff: cutoff,
    migrationCount: applied.length,
    rowCount: baseline.rowCount,
    tableCount: Object.keys(baseline.tableCounts).length,
  };
};
