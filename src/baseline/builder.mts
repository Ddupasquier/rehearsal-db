import { readPrisma8LedgerFile } from "./producers/prisma8_ledger.mjs";
import { mysqlEngine } from "../targets/mysql/mysql_server.mjs";
import { readMysqlMigrationInventory } from "../targets/mysql/mysql_migration_inventory.mjs";
import { createPrisma8Baseline } from "./producers/prisma8_builder.mjs";
import { createIsolatedBaseline } from "./producers/knex_builder.mjs";
import { describeMigrationCutoff } from "../runtime/migrations/migration_identity.mjs";
import { createDrizzleBaseline } from "./producers/drizzle_builder.mjs";
/**
 * Build a synthetic baseline from explicit project-owned local files. This module does
 * not connect to a hosted source or decide which values are safe.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { sep } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import {
  createAndActivateBaseline,
  createBaselineGenerationId,
} from "./artifact.mjs";
import { loadRehearsalConfig } from "../project/configuration.mjs";
import {
  buildMigrationLedgerInventory,
  createMigrationReplayReceipt,
  readMigrationSourceBundle,
} from "../runtime/migrations/migration_history.mjs";
import { migrationFileNaming } from "../runtime/migrations/formats/migration_file_naming.mjs";
import { validateRuntimeSanitizationPolicy } from "./sanitization_policy.mjs";
import { createPrismaBaseline } from "./producers/prisma_builder.mjs";
import { resolveProjectInput } from "./baseline_inputs.mjs";

interface SyntheticBaselineOptions {
  readonly projectRoot?: string;
  readonly configPath?: string;
  readonly recordsPath: string;
  readonly ledgerPath: string;
  readonly assetsPath?: string;
}

interface SyntheticAssetInput {
  readonly bucket: string;
  readonly objectPath: string;
  readonly contentType?: string;
  readonly file: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const parseAssets = (value: unknown): SyntheticAssetInput[] => {
  if (!Array.isArray(value)) {
    throw new Error("Synthetic assets manifest must be an array.");
  }
  return value.map((entry, index) => {
    if (
      !isObject(entry) ||
      typeof entry.bucket !== "string" ||
      typeof entry.objectPath !== "string" ||
      typeof entry.file !== "string" ||
      (entry.contentType !== undefined && typeof entry.contentType !== "string")
    ) {
      throw new Error(`Synthetic asset ${index} has an invalid shape.`);
    }
    return {
      bucket: entry.bucket,
      objectPath: entry.objectPath,
      file: entry.file,
      ...(entry.contentType === undefined
        ? {}
        : { contentType: entry.contentType }),
    };
  });
};

const readRecords = async function* (path: string): AsyncGenerator<unknown> {
  const lines = createInterface({
    input: createReadStream(path, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (line.trim() === "") continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw new Error("Synthetic baseline input contains invalid NDJSON.", {
        cause: error,
      });
    }
    yield record;
  }
};

export const createSyntheticBaselineFromFiles = async ({
  projectRoot = process.cwd(),
  configPath,
  recordsPath,
  ledgerPath,
  assetsPath,
}: SyntheticBaselineOptions) => {
  const loaded = await loadRehearsalConfig({
    projectRoot,
    ...(configPath === undefined ? {} : { configPath }),
  });
  const records = resolveProjectInput(
    loaded.projectRoot,
    recordsPath,
    "Synthetic records path",
  );
  const ledger = resolveProjectInput(
    loaded.projectRoot,
    ledgerPath,
    "Migration ledger path",
  );
  const [policyBytes, ledgerInput] = await Promise.all([
    readFile(loaded.paths.sanitizationPolicy),
    loaded.config.postgresql?.migrationTool?.kind === "prisma8"
      ? readPrisma8LedgerFile(ledger, loaded.projectRoot)
      : readFile(ledger),
  ]);
  const parsedLedger = Buffer.isBuffer(ledgerInput)
    ? JSON.parse(ledgerInput.toString("utf8"))
    : ledgerInput;
  const assets = assetsPath
    ? await Promise.all(
        parseAssets(
          JSON.parse(
            await readFile(
              resolveProjectInput(
                loaded.projectRoot,
                assetsPath,
                "Synthetic assets manifest path",
              ),
              "utf8",
            ),
          ),
        ).map(async (asset) => ({
          bucket: asset.bucket,
          objectPath: asset.objectPath,
          ...(asset.contentType === undefined
            ? {}
            : { contentType: asset.contentType }),
          content: await readFile(
            resolveProjectInput(
              loaded.projectRoot,
              asset.file,
              "Synthetic asset file path",
            ),
          ),
        })),
      )
    : [];
  const policy = validateRuntimeSanitizationPolicy(
    JSON.parse(policyBytes.toString("utf8")),
  );
  const expectedTables = policy.tables
    .filter((table) => table.sourceRows !== "EXCLUDE")
    .map((table) =>
      (table.schema ?? "public") === "public"
        ? table.name
        : `${table.schema}.${table.name}`,
    );
  if (expectedTables.length === 0) {
    throw new Error("The sanitization policy includes no restorable tables.");
  }
  const mysql = loaded.config.mysql;
  const engine = mysql ? mysqlEngine(mysql.engine) : null;
  // MySQL and MariaDB have one database and no schemas; every policy table lives in it.
  if (
    engine &&
    policy.tables.some((table) => (table.schema ?? "public") !== "public")
  )
    throw new Error(
      `A ${engine.label} sanitization policy names tables without a schema; ${engine.label} has none.`,
    );
  // A project's own Knex or TypeORM migrations on MySQL or MariaDB; Rehearsal applies
  // no SQL file.
  if (mysql?.migrationTool)
    return createIsolatedBaseline({
      loaded,
      records: readRecords(records),
      ledger: parsedLedger,
      policyBytes,
      cutoff: policy.migrationCutoff,
      expectedTables,
      assets,
    });
  if (loaded.config.postgresql?.migrationTool)
    return (
      loaded.config.postgresql.migrationTool.kind === "prisma8"
        ? createPrisma8Baseline
        : loaded.config.postgresql.migrationTool.kind === "knex" ||
            loaded.config.postgresql.migrationTool.kind === "typeorm"
          ? createIsolatedBaseline
          : loaded.config.postgresql.migrationTool.kind === "drizzle"
            ? createDrizzleBaseline
            : createPrismaBaseline
    )({
      loaded,
      records: readRecords(records),
      ledger: parsedLedger,
      policyBytes,
      cutoff: policy.migrationCutoff,
      expectedTables,
      assets,
    });
  const sourceMigrationHistory = buildMigrationLedgerInventory(
    parsedLedger,
    "Synthetic migration ledger",
  );
  const migrationCutoff = sourceMigrationHistory.at(-1);
  if (migrationCutoff === undefined) {
    throw new Error("The synthetic migration ledger is empty.");
  }
  if (policy.migrationCutoff !== migrationCutoff.version) {
    throw new Error(
      `The sanitization policy cutoff ${describeMigrationCutoff(policy.migrationCutoff)} does not match migration ledger cutoff ${migrationCutoff.version}.`,
    );
  }
  // MySQL and MariaDB read Prisma and Drizzle files with their own inventory.
  const migrationFormat =
    loaded.config.postgresql?.migrationFormat ?? mysql?.migrationFormat;
  const migrationFiles = await readMigrationSourceBundle({
    directory: new URL(
      "./",
      pathToFileURL(`${loaded.paths.migrationDirectory}${sep}`),
    ),
    sourceLedger: sourceMigrationHistory,
    ...(mysql && engine
      ? {
          readInventory: (directory: URL) =>
            readMysqlMigrationInventory(
              directory,
              mysql.migrationFormat,
              engine,
            ),
        }
      : {
          naming: migrationFileNaming(
            loaded.config.postgresql?.migrationFormat,
          ),
        }),
  });
  const migrationReceipt = createMigrationReplayReceipt({
    files: migrationFiles,
    ledger: sourceMigrationHistory,
  });
  const generationId = createBaselineGenerationId();
  const baseline = await createAndActivateBaseline({
    artifactRoot: loaded.paths.artifactDirectory,
    generationId,
    records: readRecords(records),
    metadata: {
      migrationCutoff: migrationCutoff.version,
      migrationHistorySha256: migrationReceipt.historySha256,
      sanitizationPolicySha256: createHash("sha256")
        .update(policyBytes)
        .digest("hex"),
      sourceMigrationHistory,
      // The baseline keeps only how its files are named, not run-time settings.
      ...(migrationFormat
        ? { migrationFormat: { kind: migrationFormat.kind } }
        : {}),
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
    },
    expectedTables,
    migrationFiles,
    assets,
  });
  return {
    generationId,
    migrationCutoff: baseline.migrationCutoff,
    migrationCount: Object.keys(baseline.migrations).length,
    rowCount: baseline.rowCount,
    tableCount: Object.keys(baseline.tableCounts).length,
  };
};
