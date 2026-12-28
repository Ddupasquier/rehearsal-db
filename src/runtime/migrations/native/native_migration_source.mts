import { readConfiguredPrisma8Source } from "./prisma8_source.mjs";
import {
  isIsolatedMigrationTool,
  isolatedToolProfile,
} from "./isolated_migration_tools.mjs";
import { readDrizzleMigrationInventory } from "./drizzle/drizzle_history.mjs";
import { inspectDrizzleToolchain } from "./drizzle/drizzle_toolchain.mjs";
import { drizzleMigrationFiles } from "../migration_identity.mjs";
/** Select native inventory only through explicit reviewed configuration. */
import type { loadRehearsalConfig } from "../../../project/configuration.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readMigrationFileInventory } from "../migration_history.mjs";
import { assertDbmateMigrations } from "../formats/dbmate_format.mjs";
import { GOLANG_MIGRATE_NAMING } from "../formats/golang_migrate_format.mjs";
import {
  assertFlywayCandidateFinishes,
  assertFlywayMigrations,
  FLYWAY_NAMING,
} from "../formats/flyway_format.mjs";
import { readPrismaMigrationInventory } from "./prisma/prisma_history.mjs";
import { inspectPrismaToolchain } from "./prisma/prisma_toolchain.mjs";
import { parseNativeMigrationBinding } from "./native_migration_contract.mjs";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
import { readMysqlMigrationInventory } from "../../../targets/mysql/mysql_migration_inventory.mjs";
import { mysqlEngine } from "../../../targets/mysql/mysql_server.mjs";
type LoadedRehearsalConfig = Awaited<ReturnType<typeof loadRehearsalConfig>>;

/**
 * Refuse a Flyway candidate that Flyway would hang on under its default
 * transactional lock, before any database work. Only candidates count: Flyway
 * never runs an applied migration again. Each reviewed hash is checked again
 * when its migration runs.
 */
export const assertConfiguredCandidatesFinish = async (
  loaded: Pick<LoadedRehearsalConfig, "config" | "paths">,
  candidates: readonly { readonly filename: string }[],
) => {
  const format = loaded.config.postgresql?.migrationFormat;
  if (format?.kind !== "flyway" || format.transactionalLock === false) return;
  for (const { filename } of candidates)
    assertFlywayCandidateFinishes(
      filename,
      await readFile(join(loaded.paths.migrationDirectory, filename), "utf8"),
    );
};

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
  if (loaded.config.postgresql?.migrationFormat?.kind === "golang-migrate")
    // Up files are plain SQL, so an optional review reads them as they are.
    return {
      entries: await inventoryReader(directory, {
        naming: GOLANG_MIGRATE_NAMING,
      }),
      binding: null,
    };
  if (loaded.config.postgresql?.migrationFormat?.kind === "flyway") {
    // Migrations are plain SQL, so an optional review reads them as they are.
    if (inventoryReader !== readMigrationFileInventory)
      return {
        entries: await inventoryReader(directory, { naming: FLYWAY_NAMING }),
        binding: null,
      };
    // Split the same bytes the inventory hashes, before any database work.
    const files: { filename: string; text: string }[] = [];
    const entries = await readMigrationFileInventory(directory, {
      naming: FLYWAY_NAMING,
      readBytes: async (path, filename) => {
        const bytes = await readFile(path);
        files.push({ filename, text: bytes.toString("utf8") });
        return bytes;
      },
    });
    assertFlywayMigrations(files);
    return { entries, binding: null };
  }
  if (loaded.config.postgresql?.migrationFormat?.kind === "dbmate") {
    // An optional SQL review reads its own bounded copies and reviews only up blocks.
    if (inventoryReader !== readMigrationFileInventory)
      return { entries: await inventoryReader(directory), binding: null };
    // Parse the same bytes the inventory hashes, before any database work.
    const files: { filename: string; text: string }[] = [];
    const entries = await readMigrationFileInventory(directory, {
      readBytes: async (path, filename) => {
        const bytes = await readFile(path);
        files.push({ filename, text: bytes.toString("utf8") });
        return bytes;
      },
    });
    assertDbmateMigrations(files);
    return { entries, binding: null };
  }
  // config.mysql holds the MySQL-family block for both MySQL and MariaDB.
  const mysqlTool = loaded.config.mysql?.migrationTool;
  if (loaded.config.mysql && mysqlTool) {
    const profile = isolatedToolProfile(
      mysqlTool.kind,
      loaded.config.mysql.engine,
    );
    if (inventoryReader !== readMigrationFileInventory)
      throw unsupportedSqlAnalysis(
        `SQL Insights/impact does not execute or analyze native ${profile.label} JavaScript.`,
      );
    const [inventory, toolchain] = await Promise.all([
      profile.readInventory(directory),
      profile.inspectToolchain({
        projectRoot: loaded.projectRoot,
        tool: mysqlTool,
      }),
    ]);
    return {
      entries: inventory.entries,
      binding: profile.binding({
        tool: mysqlTool,
        codeFiles: inventory.files,
        toolchainSha256: toolchain.sha256,
      }),
    };
  }
  const mysqlFormat = loaded.config.mysql?.migrationFormat;
  if (loaded.config.mysql && mysqlFormat) {
    const engine = mysqlEngine(loaded.config.mysql.engine);
    // Prisma folders and Drizzle journals are read by their layout, not by file name.
    if (inventoryReader !== readMigrationFileInventory)
      throw unsupportedSqlAnalysis(
        `Optional SQL Insights/impact analysis doesn't read ${mysqlFormat.kind === "prisma" ? "Prisma" : "Drizzle"} migrations on ${engine.label} yet. Use the rehearsal instead.`,
      );
    return {
      entries: await readMysqlMigrationInventory(
        directory,
        mysqlFormat,
        engine,
      ),
      binding: null,
    };
  }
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
  if (isIsolatedMigrationTool(tool)) {
    const profile = isolatedToolProfile(tool.kind);
    if (inventoryReader !== readMigrationFileInventory)
      throw unsupportedSqlAnalysis(
        `SQL Insights/impact does not execute or analyze native ${profile.label} JavaScript.`,
      );
    const [inventory, toolchain] = await Promise.all([
      profile.readInventory(directory),
      profile.inspectToolchain({ projectRoot: loaded.projectRoot, tool }),
    ]);
    return {
      entries: inventory.entries,
      binding: profile.binding({
        tool,
        codeFiles: inventory.files,
        toolchainSha256: toolchain.sha256,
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
