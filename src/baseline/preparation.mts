import { readConfiguredPrisma8Source } from "../runtime/migrations/native/prisma8_source.mjs";
import {
  verifyPrisma8Ledger,
  readPrisma8LedgerFile,
} from "./producers/prisma8_ledger.mjs";
import {
  readKnexMigrationInventory,
  verifyKnexMigrationLedger,
} from "../runtime/migrations/native/knex/knex_history.mjs";
import {
  readDrizzleMigrationInventory,
  verifyDrizzleMigrationLedger,
} from "../runtime/migrations/native/drizzle/drizzle_history.mjs";
import {
  drizzleMigrationFiles,
  type AnyMigrationFileEntry,
  type MigrationCutoff,
} from "../runtime/migrations/migration_identity.mjs";
/**
 * Purpose: Inspect explicit local synthetic records and migration evidence, then
 * create a fail-closed sanitization-policy draft for human review.
 */

import { createReadStream } from "node:fs";
import { access, lstat, mkdir, open, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { RehearsalError } from "../shared/diagnostics.mjs";
import { pathToFileURL } from "node:url";
import { loadRehearsalConfig } from "../project/configuration.mjs";
import {
  buildMigrationLedgerInventory,
  type MigrationLedgerEntry,
  type MigrationFileEntry,
} from "../runtime/migrations/migration_history.mjs";
import {
  readPrismaMigrationInventory,
  verifyPrismaMigrationLedger,
} from "../runtime/migrations/native/prisma/prisma_history.mjs";

const identifierPattern = /^[a-z][a-z0-9_]{0,62}$/u;
const storageBucketPattern = /^[a-z0-9][a-z0-9.-]{0,99}$/u;

export interface SyntheticTableInspection {
  readonly schema: string;
  readonly name: string;
  readonly rowCount: number;
  readonly columns: string[];
}

interface SyntheticRecordInspection {
  readonly rowCount: number;
  readonly tables: SyntheticTableInspection[];
}

export interface BaselineInputInspection extends SyntheticRecordInspection {
  readonly projectRoot: string;
  readonly recordsPath: string;
  readonly ledgerPath: string;
  readonly assetsPath?: string;
  readonly migrationHistory: (MigrationLedgerEntry | AnyMigrationFileEntry)[];
  readonly migrationCutoff: MigrationCutoff;
  readonly migrationCount: number;
  readonly assetCount: number;
}

export interface BaselinePreparationPlan extends SyntheticRecordInspection {
  readonly projectRoot: string;
  readonly destination: string;
  readonly destinationRelative: string;
  readonly recordsPath: string;
  readonly ledgerPath: string;
  readonly migrationCutoff: MigrationCutoff;
  readonly migrationCount: number;
  readonly content: string;
}

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

const resolveProjectInput = (
  projectRoot: string,
  value: unknown,
  label: string,
): string => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} is required.`);
  }
  const path = resolve(projectRoot, value);
  const owned = relative(projectRoot, path);
  if (
    owned === "" ||
    owned === ".." ||
    owned.startsWith(`..${sep}`) ||
    isAbsolute(owned)
  ) {
    throw new Error(`${label} must be a file inside the project root.`);
  }
  return path;
};

const pathExists = (path: string): Promise<boolean> =>
  access(path)
    .then(() => true)
    .catch((error) => {
      if (hasErrorCode(error, "ENOENT")) return false;
      throw error;
    });

const assertRegularInput = async (
  path: string,
  label: string,
): Promise<void> => {
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(path);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT"))
      throw new Error(`${label} does not exist.`);
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${label} must be a regular project-local file.`);
  }
};

const inspectSyntheticRecords = async (
  path: string,
): Promise<SyntheticRecordInspection> => {
  const tables = new Map<
    string,
    {
      schema: string;
      name: string;
      rowCount: number;
      columns: Set<string>;
    }
  >();
  let rowCount = 0;
  const lines = createInterface({
    input: createReadStream(path, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw new Error("Synthetic baseline input contains invalid NDJSON.", {
        cause: error,
      });
    }
    if (
      typeof record !== "object" ||
      record === null ||
      Array.isArray(record) ||
      !("table" in record) ||
      typeof record.table !== "string" ||
      !("row" in record) ||
      typeof record.row !== "object" ||
      record.row === null ||
      Array.isArray(record.row) ||
      ("schema" in record &&
        record.schema !== undefined &&
        typeof record.schema !== "string")
    ) {
      throw new Error("A synthetic baseline record has an invalid shape.");
    }
    const schema =
      "schema" in record && typeof record.schema === "string"
        ? record.schema
        : "public";
    if (
      !identifierPattern.test(schema) ||
      !identifierPattern.test(record.table)
    ) {
      throw new Error("A synthetic baseline record has an invalid shape.");
    }
    const columns = Object.keys(record.row);
    if (
      columns.length === 0 ||
      columns.some((column) => !identifierPattern.test(column))
    ) {
      throw new Error(
        `Synthetic baseline table ${record.table} has invalid or empty columns.`,
      );
    }
    const key =
      schema === "public" ? record.table : `${schema}.${record.table}`;
    const table = tables.get(key) ?? {
      schema,
      name: record.table,
      rowCount: 0,
      columns: new Set(),
    };
    table.rowCount += 1;
    for (const column of columns) table.columns.add(column);
    tables.set(key, table);
    rowCount += 1;
  }
  if (rowCount === 0) {
    throw new Error("Synthetic baseline input contains no records.");
  }
  return {
    rowCount,
    tables: [...tables.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((table) => ({
        schema: table.schema,
        name: table.name,
        rowCount: table.rowCount,
        columns: [...table.columns].sort(),
      })),
  };
};

const inspectAssetManifest = async (
  path: string,
  projectRoot: string,
): Promise<{ assetCount: number }> => {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error("Storage asset manifest contains invalid JSON.", {
      cause: error,
    });
  }
  if (!Array.isArray(manifest)) {
    throw new Error("Storage asset manifest must be a JSON array.");
  }
  const destinations = new Set<string>();
  for (const [index, asset] of manifest.entries()) {
    if (
      typeof asset !== "object" ||
      asset === null ||
      Array.isArray(asset) ||
      !("bucket" in asset) ||
      typeof asset.bucket !== "string" ||
      !storageBucketPattern.test(asset.bucket) ||
      !("objectPath" in asset) ||
      typeof asset.objectPath !== "string" ||
      !asset.objectPath ||
      asset.objectPath
        .split("/")
        .some(
          (segment: string) => !segment || segment === "." || segment === "..",
        ) ||
      !("file" in asset) ||
      typeof asset.file !== "string" ||
      !asset.file.trim() ||
      ("contentType" in asset &&
        asset.contentType !== undefined &&
        typeof asset.contentType !== "string")
    ) {
      throw new Error(
        `Storage asset manifest entry ${index + 1} has an invalid shape.`,
      );
    }
    const destination = `${asset.bucket}/${asset.objectPath}`;
    if (destinations.has(destination)) {
      throw new Error(`Duplicate Storage asset destination: ${destination}.`);
    }
    destinations.add(destination);
    const assetFile = resolveProjectInput(
      projectRoot,
      asset.file,
      `Storage asset file in entry ${index + 1}`,
    );
    await assertRegularInput(
      assetFile,
      `Storage asset file in entry ${index + 1}`,
    );
  }
  return { assetCount: manifest.length };
};

export const inspectBaselineInputFiles = async ({
  projectRoot = process.cwd(),
  configPath,
  recordsPath,
  ledgerPath,
  assetsPath,
}: {
  projectRoot?: string;
  configPath?: string;
  recordsPath: string;
  ledgerPath: string;
  assetsPath?: string;
}): Promise<BaselineInputInspection> => {
  const loaded = await loadRehearsalConfig({
    projectRoot,
    ...(configPath === undefined ? {} : { configPath }),
  });
  if (
    loaded.config.postgresql?.migrationTool &&
    (assetsPath || loaded.config.preparation)
  )
    throw new Error(
      "Native baseline preparation requires reviewed local records and ledger without hosted preparation or Storage assets.",
    );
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
  const assets = assetsPath
    ? resolveProjectInput(
        loaded.projectRoot,
        assetsPath,
        "Storage asset manifest path",
      )
    : undefined;
  await Promise.all([
    assertRegularInput(records, "Synthetic records path"),
    assertRegularInput(ledger, "Migration ledger path"),
    ...(assets
      ? [assertRegularInput(assets, "Storage asset manifest path")]
      : []),
  ]);
  let ledgerRows;
  if (loaded.config.postgresql?.migrationTool?.kind === "prisma8")
    ledgerRows = await readPrisma8LedgerFile(ledger, loaded.projectRoot);
  else {
    try {
      ledgerRows = JSON.parse(await readFile(ledger, "utf8"));
    } catch (error) {
      throw new Error("Migration ledger contains invalid JSON.", {
        cause: error,
      });
    }
  }
  let migrationHistory: (MigrationLedgerEntry | AnyMigrationFileEntry)[];
  if (loaded.config.postgresql?.migrationTool?.kind === "prisma8") {
    const source = await readConfiguredPrisma8Source(loaded);
    verifyPrisma8Ledger({
      value: ledgerRows,
      entries: source.entries,
      profileHash: source.binding.profileHash,
      complete: true,
    });
    migrationHistory = source.entries;
  } else if (loaded.config.postgresql?.migrationTool?.kind === "knex") {
    const inventory = await readKnexMigrationInventory(
      pathToFileURL(`${loaded.paths.migrationDirectory}/`),
    );
    const history = verifyKnexMigrationLedger({
      rows: ledgerRows,
      entries: inventory.entries,
    });
    if (history.length !== inventory.entries.length)
      throw new Error(
        "Knex baseline requires the complete source history applied; pending migration entries are not supported during baseline creation.",
      );
    migrationHistory = inventory.entries;
  } else if (loaded.config.postgresql?.migrationTool?.kind === "drizzle") {
    const inventory = await readDrizzleMigrationInventory(
      pathToFileURL(`${loaded.paths.migrationDirectory}/`),
    );
    const history = verifyDrizzleMigrationLedger({
      rows: ledgerRows,
      entries: inventory.entries,
    });
    if (history.length !== inventory.entries.length)
      throw new Error(
        "Drizzle baseline requires the complete source journal applied; pending journal entries are not supported during baseline creation.",
      );
    migrationHistory = drizzleMigrationFiles(inventory.entries);
  } else if (loaded.config.postgresql?.migrationTool) {
    const inventory = await readPrismaMigrationInventory(
      pathToFileURL(`${loaded.paths.migrationDirectory}/`),
    );
    const nativeLedger = verifyPrismaMigrationLedger({
      rows: ledgerRows,
      entries: inventory.entries,
    });
    // Preserve native path/checksum identities; never fabricate SQL statement receipts.
    migrationHistory = inventory.entries.slice(0, nativeLedger.length);
  } else {
    migrationHistory = buildMigrationLedgerInventory(
      ledgerRows,
      "Synthetic migration ledger",
    );
  }
  const latestMigration = migrationHistory.at(-1);
  if (!latestMigration) {
    throw new Error("Synthetic migration ledger is empty or unavailable.");
  }
  const [inspection, assetInspection] = await Promise.all([
    inspectSyntheticRecords(records),
    assets
      ? inspectAssetManifest(assets, loaded.projectRoot)
      : Promise.resolve({ assetCount: 0 }),
  ]);
  return {
    projectRoot: loaded.projectRoot,
    recordsPath: relative(loaded.projectRoot, records),
    ledgerPath: relative(loaded.projectRoot, ledger),
    ...(assets ? { assetsPath: relative(loaded.projectRoot, assets) } : {}),
    migrationHistory,
    migrationCutoff:
      "nativeIdentity" in latestMigration
        ? latestMigration.nativeIdentity
        : latestMigration.version,
    migrationCount: migrationHistory.length,
    rowCount: inspection.rowCount,
    tables: inspection.tables,
    assetCount: assetInspection.assetCount,
  };
};

const renderPolicyDraft = ({
  migrationCutoff,
  tables,
}: {
  migrationCutoff: MigrationCutoff;
  tables: readonly SyntheticTableInspection[];
}): string =>
  `${JSON.stringify(
    {
      policyVersion: 1,
      draft: true,
      migrationCutoff,
      tables: tables.map((table) => ({
        ...(table.schema === "public" ? {} : { schema: table.schema }),
        name: table.name,
        group: "synthetic",
        sourceRows: "STREAM AND SANITIZE",
        columns: table.columns.map((name) => ({
          name,
          action: "REVIEW REQUIRED",
          generated: "REVIEW REQUIRED",
          identity: "REVIEW REQUIRED",
          foreignKey: "REVIEW REQUIRED",
        })),
      })),
    },
    null,
    2,
  )}\n`;

export const planBaselinePreparation = async ({
  projectRoot = process.cwd(),
  configPath,
  recordsPath,
  ledgerPath,
}: {
  projectRoot?: string;
  configPath?: string;
  recordsPath: string;
  ledgerPath: string;
}): Promise<BaselinePreparationPlan> => {
  const loaded = await loadRehearsalConfig({
    projectRoot,
    ...(configPath === undefined ? {} : { configPath }),
  });
  // The draft reads NDJSON records and a SQL-statement ledger; SQLite uses neither.
  if (loaded.config.runtime.target === "sqlite")
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "BASELINE_PREPARE_TARGET_UNSUPPORTED",
      message:
        "baseline prepare drafts a policy from NDJSON records for PostgreSQL and Supabase projects; it does not support SQLite yet.",
      refused: "Rehearsal did not read the records or ledger, or write a file.",
      suggestions: [
        "Run rehearsal baseline draft --through=<migration> to draft the ledger, synthetic records and privacy policy from your migrations.",
        `Or write the SQLite privacy policy at ${relative(loaded.projectRoot, loaded.paths.sanitizationPolicy)} and the checksum ledger as described in https://ddupasquier.github.io/rehearsal-db/sqlite/, then run rehearsal baseline create --records=<source.sqlite> --ledger=<ledger.json>.`,
      ],
    });
  const inspection = await inspectBaselineInputFiles({
    projectRoot: loaded.projectRoot,
    ...(configPath === undefined ? {} : { configPath }),
    recordsPath,
    ledgerPath,
  });
  const destination = loaded.paths.sanitizationPolicy;
  if (await pathExists(destination)) {
    throw new Error(
      `Rehearsal baseline preparation will not overwrite ${relative(loaded.projectRoot, destination)}.`,
    );
  }
  return {
    projectRoot: loaded.projectRoot,
    destination,
    destinationRelative: relative(loaded.projectRoot, destination),
    recordsPath: inspection.recordsPath,
    ledgerPath: inspection.ledgerPath,
    migrationCutoff: inspection.migrationCutoff,
    migrationCount: inspection.migrationCount,
    rowCount: inspection.rowCount,
    tables: inspection.tables,
    content: renderPolicyDraft({
      migrationCutoff: inspection.migrationCutoff,
      tables: inspection.tables,
    }),
  };
};

export const applyBaselinePreparation = async (
  plan: BaselinePreparationPlan,
): Promise<void> => {
  if (await pathExists(plan.destination)) {
    throw new Error(
      `Rehearsal baseline preparation will not overwrite ${plan.destinationRelative}.`,
    );
  }
  await mkdir(dirname(plan.destination), { recursive: true, mode: 0o700 });
  const handle = await open(plan.destination, "wx", 0o600);
  try {
    await handle.writeFile(plan.content);
    await handle.sync();
  } finally {
    await handle.close();
  }
};

export const summarizeBaselinePreparation = (
  plan: BaselinePreparationPlan,
  { mode }: { mode: "preview" | "written" },
): {
  mode: "preview" | "written";
  destination: string;
  recordsPath: string;
  ledgerPath: string;
  migrationCutoff: MigrationCutoff;
  migrationCount: number;
  rowCount: number;
  tables: readonly SyntheticTableInspection[];
  nextAction: string;
} => ({
  mode,
  destination: plan.destinationRelative,
  recordsPath: plan.recordsPath,
  ledgerPath: plan.ledgerPath,
  migrationCutoff: plan.migrationCutoff,
  migrationCount: plan.migrationCount,
  rowCount: plan.rowCount,
  tables: plan.tables,
  nextAction:
    mode === "written"
      ? `Review every REVIEW REQUIRED decision in ${plan.destinationRelative}, remove draft only after review, then create the baseline.`
      : "Review this schema-only summary, then rerun with --write to create the draft.",
});
