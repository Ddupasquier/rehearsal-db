import { readConfiguredPrisma8Source } from "./prisma8_source.mjs";
import { readKnexMigrationInventory } from "./knex/knex_history.mjs";
import { inspectKnexToolchain } from "./knex/knex_toolchain.mjs";
import { KNEX_WORKER_POLICY_SHA256 } from "./knex/knex_isolation_contract.mjs";
import { readDrizzleMigrationInventory } from "./drizzle/drizzle_history.mjs";
import { inspectDrizzleToolchain } from "./drizzle/drizzle_toolchain.mjs";
import { drizzleMigrationFiles } from "../migration_identity.mjs";
/** Select native inventory only through explicit reviewed PostgreSQL configuration. */
import type { loadRehearsalConfig } from "../../../project/configuration.mjs";
import { pathToFileURL } from "node:url";
import { readMigrationFileInventory } from "../migration_history.mjs";
import { readPrismaMigrationInventory } from "./prisma/prisma_history.mjs";
import { inspectPrismaToolchain } from "./prisma/prisma_toolchain.mjs";
import { parseNativeMigrationBinding } from "./native_migration_contract.mjs";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
type LoadedRehearsalConfig = Awaited<ReturnType<typeof loadRehearsalConfig>>;

/** An optional SQL analysis that does not apply to this tool is a refusal, not an internal failure. */
const unsupportedSqlAnalysis = (message: string) =>
  new RehearsalError({
    category: "configuration_invalid",
    code: "CONFIGURATION_INVALID",
    message,
    refused: "No SQL was executed and no database or engine was contacted.",
    suggestions: [
      "Use the native migration review and a disposable rehearsal for this migration tool.",
    ],
  });

export const readConfiguredMigrationSource = async (
  loaded: Pick<LoadedRehearsalConfig, "config" | "projectRoot" | "paths">,
  inventoryReader = readMigrationFileInventory,
) => {
  const directory = pathToFileURL(`${loaded.paths.migrationDirectory}/`);
  const tool = loaded.config.postgresql?.migrationTool;
  if (!tool)
    return { entries: await inventoryReader(directory), binding: null };
  if (tool.kind === "prisma8") {
    if (inventoryReader !== readMigrationFileInventory)
      throw unsupportedSqlAnalysis(
        "This optional SQL inspector is not qualified for compiled Prisma 8 operations.",
      );
    const source = await readConfiguredPrisma8Source(loaded);
    return { entries: source.entries, binding: source.binding };
  }
  if (tool.kind === "knex") {
    if (inventoryReader !== readMigrationFileInventory)
      throw unsupportedSqlAnalysis(
        "SQL Insights/impact does not execute or analyze native Knex JavaScript.",
      );
    const [inventory, toolchain] = await Promise.all([
      readKnexMigrationInventory(directory),
      inspectKnexToolchain({ projectRoot: loaded.projectRoot, tool }),
    ]);
    return {
      entries: inventory.entries,
      binding: parseNativeMigrationBinding({
        schemaVersion: 1,
        kind: "knex",
        version: "3.3.0",
        driver: "pg",
        driverVersion: "8.23.1",
        provider: "postgresql",
        bundleSha256: inventory.bundleSha256,
        codeFiles: inventory.files,
        toolchainSha256: toolchain.sha256,
        isolationPolicySha256: KNEX_WORKER_POLICY_SHA256,
        historicalFileChecksums: "unavailable",
        ledger: { schema: "public", table: "knex_migrations" },
      }),
    };
  }
  if (tool.kind === "drizzle") {
    const nativeReader = (
      inventoryReader as typeof inventoryReader & {
        readDrizzle?: typeof readDrizzleMigrationInventory;
      }
    ).readDrizzle;
    if (inventoryReader !== readMigrationFileInventory && !nativeReader)
      throw unsupportedSqlAnalysis(
        "This optional inspector is not qualified for native Drizzle histories.",
      );
    const [inventory, toolchain] = await Promise.all([
      (nativeReader ?? readDrizzleMigrationInventory)(directory),
      inspectDrizzleToolchain({ projectRoot: loaded.projectRoot, tool }),
    ]);
    return {
      entries: drizzleMigrationFiles(inventory.entries),
      binding: parseNativeMigrationBinding({
        ...inventory.binding,
        driver: "pg",
        driverVersion: "8.23.1",
        toolchainSha256: toolchain.sha256,
      }),
    };
  }
  const nativeReader = (
    inventoryReader as typeof inventoryReader & {
      readPrisma?: typeof readPrismaMigrationInventory;
    }
  ).readPrisma;
  if (inventoryReader !== readMigrationFileInventory && !nativeReader)
    throw unsupportedSqlAnalysis(
      "Optional SQL Insights/impact analysis is not yet qualified for native Prisma histories. Use the native migration review and rehearsal instead.",
    );
  const [inventory, toolchain] = await Promise.all([
    (nativeReader ?? readPrismaMigrationInventory)(directory),
    inspectPrismaToolchain({
      projectRoot: loaded.projectRoot,
      packageDirectory: tool.packageDirectory,
    }),
  ]);
  return {
    entries: inventory.entries,
    binding: parseNativeMigrationBinding({
      ...inventory.binding,
      toolchainSha256: toolchain.sha256,
    }),
  };
};
