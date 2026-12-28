import {
  verifyPrisma8BaselineHistory,
  writePrisma8BaselineFiles,
  type Prisma8BaselineHistory,
} from "./producers/prisma8_baseline_contract.mjs";
import { readPrisma8CompiledFiles } from "../runtime/migrations/native/prisma8/prisma8_inventory.mjs";
import type { KnexBaselineHistory } from "../runtime/migrations/native/knex/knex_baseline_contract.mjs";
import type { TypeormBaselineHistory } from "../runtime/migrations/native/typeorm/typeorm_baseline_contract.mjs";
import {
  isIsolatedToolKind,
  isolatedToolProfile,
  type IsolatedMigrationBinding,
} from "../runtime/migrations/native/isolated_migration_tools.mjs";
import { verifyDrizzleBaselineHistory } from "../runtime/migrations/native/drizzle/drizzle_baseline_contract.mjs";
import {
  mysqlBaselineFormatFor,
  mysqlBaselineShapeIsConsistent,
  type MysqlBaselineEngine,
} from "./mysql_baseline_contract.mjs";
/**
 * Purpose: Write, verify, and atomically activate immutable sanitized Rehearsal
 * baseline generations. Do not run directly; this module is reusable script
 * infrastructure.
 */

import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createMigrationReplayReceipt,
  type MigrationLedgerEntry,
  type MigrationSourceEntry,
} from "../runtime/migrations/migration_history.mjs";
import { verifyBaselineShapeEvidence } from "../source/shaping/shape_evidence.mjs";
import type { BaselineShapeEvidence } from "../source/shaping/shape_contract.mjs";
import { readBoundedShapeJson } from "../source/shaping/shape_json.mjs";
import { ensureArtifactDirectory } from "../shared/artifact_directory.mjs";
import { RehearsalError } from "../shared/diagnostics.mjs";
import { readPrismaMigrationInventory } from "../runtime/migrations/native/prisma/prisma_history.mjs";
import {
  parseNativeMigrationBinding,
  type NativeMigrationBinding,
} from "../runtime/migrations/native/native_migration_contract.mjs";

import type { MigrationCutoff } from "../runtime/migrations/migration_identity.mjs";
import type {
  MigrationFormat,
  MysqlMigrationFormat,
} from "../project/configuration/configuration_migration_format.mjs";
import {
  readDrizzleMigrationInventory,
  type DrizzleMigrationEntry,
  type DrizzleLedgerEntry,
} from "../runtime/migrations/native/drizzle/drizzle_history.mjs";
import {
  parseDrizzleMigrationIdentity,
  sameMigrationCutoff,
} from "../runtime/migrations/migration_identity.mjs";

type ByteChunk = string | Uint8Array;
type ByteStream = Iterable<ByteChunk> | AsyncIterable<ByteChunk>;

export interface BaselineRecord {
  readonly schema?: string;
  readonly table: string;
  readonly row: Readonly<Record<string, unknown>>;
}

export interface BaselineMigrationFile {
  readonly filename: string;
  readonly content: string;
  readonly fileSha256?: string;
  readonly version?: string;
  readonly name?: string;
}

export interface BaselineStorageAsset {
  readonly bucket: string;
  readonly objectPath: string;
  readonly contentType?: string;
  readonly content: Buffer | ByteStream;
}

export interface BaselineMetadata extends Record<string, unknown> {
  readonly nativeMigrations?: NativeMigrationBinding;
  /**
   * The tool format whose SQL files the baseline holds, under the tool's own names.
   * Prisma and Drizzle appear only on MySQL and MariaDB baselines (format 9).
   */
  readonly migrationFormat?: MigrationFormat | MysqlMigrationFormat;
  readonly migrationCutoff: MigrationCutoff;
  readonly migrationHistorySha256: string;
  readonly sanitizationPolicySha256: string;
  readonly sourceMigrationHistory?: readonly MigrationLedgerEntry[];
  readonly prisma8History?: Prisma8BaselineHistory;
  readonly knexHistory?: KnexBaselineHistory;
  readonly typeormHistory?: TypeormBaselineHistory;
  /** Present exactly on MySQL and MariaDB baselines (formats 9, 10 and 11). */
  readonly mysql?: MysqlBaselineEngine;
  readonly drizzleHistory?: Readonly<{
    schemaVersion: 1;
    entries: readonly DrizzleMigrationEntry[];
    sourceLedger: readonly DrizzleLedgerEntry[];
    journal: Readonly<{
      path: "meta/_journal.json";
      sha256: string;
      bytes: number;
    }>;
  }>;
}

interface ContentReceipt {
  readonly sha256: string;
  readonly bytes: number;
}

interface StorageAssetReceipt extends ContentReceipt {
  readonly bucket: string;
  readonly objectPath: string;
  readonly contentType: string;
}

export interface BaselineManifest extends BaselineMetadata {
  readonly formatVersion: 1 | 2 | 3 | 4 | 5 | 7 | 8 | 9 | 10 | 11;
  readonly generationId: string;
  readonly rowCount: number;
  readonly tableCounts: Readonly<Record<string, number>>;
  readonly files: Readonly<
    Record<string, Readonly<{ sha256: string; rows?: number; bytes?: number }>>
  >;
  readonly storageAssets: Readonly<Record<string, StorageAssetReceipt>>;
  readonly migrations: Readonly<Record<string, Readonly<{ sha256: string }>>>;
}

export interface ActiveBaselinePaths {
  readonly artifactRoot: string;
  readonly generationDirectory: string;
  readonly dataPath: string;
  readonly manifestPath: string;
  readonly migrationsDirectory: string;
  readonly schemaPath: string;
}

export interface BaselinePrunePlan {
  readonly retained: string[];
  readonly removed: string[];
}

export interface BaselineGenerationSummary {
  readonly nativeMigrations?: NativeMigrationBinding;
  readonly generationId: string;
  readonly createdAt: string | null;
  readonly active: boolean;
  readonly formatVersion: 1 | 2 | 3 | 4 | 5 | 7 | 8 | 9 | 10 | 11;
  readonly rowCount: number;
  readonly tableCount: number;
  readonly migrationCount: number;
  readonly migrationCutoff: MigrationCutoff;
  readonly storageAssetCount: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hasErrorCode = (error: unknown, code: string): boolean =>
  isObject(error) && error.code === code;

const isBaselineRecord = (value: unknown): value is BaselineRecord =>
  isObject(value) &&
  (value.schema === undefined ||
    (typeof value.schema === "string" &&
      /^[a-z][a-z0-9_]{0,62}$/u.test(value.schema))) &&
  typeof value.table === "string" &&
  /^[a-z][a-z0-9_]{0,62}$/u.test(value.table) &&
  isObject(value.row);

const isByteStream = (value: unknown): value is ByteStream =>
  value !== null &&
  value !== undefined &&
  (Symbol.iterator in Object(value) || Symbol.asyncIterator in Object(value));

const parseManifest = (source: string): BaselineManifest => {
  const parsed: unknown = JSON.parse(source);
  if (!isObject(parsed)) {
    throw new Error("A Rehearsal baseline manifest must be an object.");
  }
  return parsed as unknown as BaselineManifest;
};

const generationPattern = /^\d{8}T\d{6}Z-[a-f0-9]{12}$/u;
const buildPrefix = ".building-";
const generationsDirectoryName = "generations";
const currentLinkName = "current";
// Supabase CLI and hand-written names often use hyphens or capitals. The name stays
// a single path segment: no dots, separators, spaces or control characters.
const migrationNamePattern = /^\d{14}_[A-Za-z0-9_-]+\.sql$/u;
// A golang-migrate baseline holds the up files under their own names.
// The names a baseline keeps for each format: a pattern, its shape and an example.
const sqlMigrationNames = (format: BaselineMetadata["migrationFormat"]) =>
  format?.kind === "golang-migrate"
    ? {
        pattern: /^\d{14}_[A-Za-z0-9_-]+\.up\.sql$/u,
        expected: "YYYYMMDDHHMMSS_name.up.sql",
        example: "20260101000000_create_widgets.up.sql",
      }
    : format?.kind === "flyway"
      ? {
          pattern: /^V\d{14}__[A-Za-z0-9_-]+\.sql$/u,
          expected: "VYYYYMMDDHHMMSS__description.sql",
          example: "V20260101000000__create_widgets.sql",
        }
      : // Rehearsal names a Prisma migration after its folder, and a Drizzle one after its tag.
        format?.kind === "prisma"
        ? {
            pattern: /^\d{1,14}_[A-Za-z0-9_-]{1,180}\.sql$/u,
            expected: "<number>_<name>.sql, after the migration's folder",
            example: "20260101000000_create_widgets.sql",
          }
        : format?.kind === "drizzle"
          ? {
              pattern: /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}\.sql$/u,
              expected: "<tag>.sql, after the journal entry's tag",
              example: "0000_create_widgets.sql",
            }
          : {
              pattern: migrationNamePattern,
              expected: "YYYYMMDDHHMMSS_name.sql",
              example: "20260101000000_create_widgets.sql",
            };
const sqlMigrationNamePattern = (format: BaselineMetadata["migrationFormat"]) =>
  sqlMigrationNames(format).pattern;
const unsupportedBaselineMigrationName = (
  filename: string,
  format: BaselineMetadata["migrationFormat"],
) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "MIGRATION_NAME_UNSUPPORTED",
    message:
      format?.kind === "prisma" || format?.kind === "drizzle"
        ? `A baseline cannot include the migration ${JSON.stringify(filename)}: a ${format.kind === "prisma" ? "Prisma folder" : "Drizzle tag"} name may use only letters, digits, underscores and hyphens.`
        : `A baseline cannot include the migration ${JSON.stringify(filename)}: after its 14-digit version, a SQL migration name may use only letters, digits, underscores and hyphens.`,
    expected: sqlMigrationNames(format).expected,
    actual: filename,
    refused: "No baseline was created and the active baseline is unchanged.",
    suggestions: [
      `Rename the migration, for example to ${sqlMigrationNames(format).example}, or create the baseline through an earlier migration.`,
    ],
  });
const storageBucketPattern = /^[a-z0-9][a-z0-9.-]{0,99}$/u;
const maximumAssetBytes = 50 * 1024 * 1024;
const maximumTotalAssetBytes = 2 * 1024 * 1024 * 1024;
const relationPattern = /^(?:[a-z][a-z0-9_]{0,62}\.)?[a-z][a-z0-9_]{0,62}$/u;
const relationKey = (schema: string, table: string): string =>
  schema === "public" ? table : `${schema}.${table}`;

const canonicalJson = (value: unknown): string =>
  `${JSON.stringify(value, null, "\t")}\n`;

const assertGenerationId = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new Error("Invalid Rehearsal baseline generation identifier.");
  }
  if (!generationPattern.test(value)) {
    throw new Error(
      `Invalid Rehearsal baseline generation identifier: ${value}`,
    );
  }
  return value;
};

const generationCreatedAt = (generationId: string): string | null => {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/u.exec(
    generationId,
  );
  return match
    ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`
    : null;
};

const assertArtifactRoot = (artifactRoot: string): string => {
  const resolved = resolve(artifactRoot);
  if (basename(resolved) !== ".rehearsal" || resolved === sep) {
    throw new Error(
      `Refusing an unsafe Rehearsal artifact root: ${artifactRoot}`,
    );
  }
  return resolved;
};

const pathInside = (parent: string, child: string): boolean => {
  const childRelative = relative(parent, child);
  return (
    childRelative !== "" &&
    !childRelative.startsWith(`..${sep}`) &&
    childRelative !== ".." &&
    !childRelative.startsWith(sep)
  );
};

const assertInsideRoot = (root: string, target: string): string => {
  if (!pathInside(root, target)) {
    throw new Error(`Rehearsal artifact path escaped its root: ${target}`);
  }
  return target;
};

const writeImmutableFile = async (
  path: string,
  content: string | Uint8Array,
): Promise<void> => {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(path, 0o400);
};

const assetRelativePath = (bucket: string, objectPath: string): string => {
  if (!storageBucketPattern.test(bucket)) {
    throw new Error(`Invalid Rehearsal Storage bucket: ${bucket}.`);
  }
  const segments = objectPath.split("/");
  if (
    !objectPath ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error(`Invalid Rehearsal Storage object path: ${objectPath}.`);
  }
  return join(
    "storage",
    encodeURIComponent(bucket),
    ...segments.map(encodeURIComponent),
  );
};

const verifyNoSymlink = async (path: string, label: string): Promise<void> => {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) {
      throw new Error(`${label} may not be a symbolic link.`);
    }
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
  }
};

const makeArtifactTreeWritable = async (path: string): Promise<void> => {
  await chmod(path, 0o700).catch(() => undefined);
  for (const entry of await readdir(path, { withFileTypes: true }).catch(
    () => [],
  )) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await makeArtifactTreeWritable(child);
    else if (!entry.isSymbolicLink()) await chmod(child, 0o600);
  }
};

export const createBaselineGenerationId = ({
  now = new Date(),
}: {
  now?: Date;
} = {}): string => {
  const timestamp = now
    .toISOString()
    .replace(/\.\d{3}Z$/u, "Z")
    .replaceAll("-", "")
    .replaceAll(":", "");
  return `${timestamp}-${randomBytes(6).toString("hex")}`;
};

export const createAndActivateBaseline = async ({
  artifactRoot,
  generationId = createBaselineGenerationId(),
  records,
  metadata,
  expectedTables = [],
  migrationFiles = [],
  assets = [],
  schemaSql = null,
  activate = true,
  shapeEvidence,
  migrationLock,
  migrationJournal,
  prisma8Files,
  migrationSupportFiles = [],
}: {
  artifactRoot: string;
  generationId?: string;
  records: Iterable<unknown> | AsyncIterable<unknown>;
  metadata: BaselineMetadata;
  expectedTables?: readonly string[];
  migrationFiles?:
    | readonly BaselineMigrationFile[]
    | Promise<readonly BaselineMigrationFile[]>
    | (() =>
        | readonly BaselineMigrationFile[]
        | Promise<readonly BaselineMigrationFile[]>);
  assets?: Iterable<BaselineStorageAsset> | AsyncIterable<BaselineStorageAsset>;
  schemaSql?: string | null;
  activate?: boolean;
  shapeEvidence?: BaselineShapeEvidence;
  migrationLock?: Uint8Array;
  migrationJournal?: Uint8Array;
  prisma8Files?: ReadonlyMap<string, Buffer>;
  migrationSupportFiles?: readonly {
    filename: string;
    fileSha256: string;
    content: Buffer;
  }[];
}): Promise<BaselineManifest> => {
  let preparedPrisma8Files: ReadonlyMap<string, Buffer> | undefined;
  if (metadata.nativeMigrations?.kind === "prisma8") {
    metadata = structuredClone(metadata);
    if (
      !prisma8Files ||
      migrationLock !== undefined ||
      migrationJournal !== undefined ||
      schemaSql !== null
    )
      throw new Error(
        "Prisma 8 baseline requires its reviewed compiled bundle and no legacy schema, lock or journal.",
      );
    const migrations = Object.fromEntries(
      (metadata.prisma8History?.entries ?? []).map((e) => [
        e.filename,
        { sha256: e.fileSha256 },
      ]),
    );
    preparedPrisma8Files = verifyPrisma8BaselineHistory({
      binding: metadata.nativeMigrations,
      history: metadata.prisma8History,
      cutoff: metadata.migrationCutoff,
      migrations,
      files: prisma8Files,
      historySha256: metadata.migrationHistorySha256,
    }).files;
  } else if (prisma8Files !== undefined)
    throw new Error(
      "Prisma 8 compiled files require an explicit Prisma 8 binding.",
    );
  let preparedNativeFiles: readonly BaselineMigrationFile[] | undefined;
  const isolatedKind = metadata.nativeMigrations?.kind;
  if (isIsolatedToolKind(isolatedKind)) {
    // Knex and TypeORM keep their project code: the migration modules, which get
    // receipts, and the files beside them. A TypeORM module's top-level source maps
    // and declarations travel as support files.
    const profile = isolatedToolProfile(isolatedKind),
      label = profile.label;
    if (migrationLock !== undefined || migrationJournal !== undefined)
      throw new Error(
        `${label} baseline cannot contain another native producer's metadata.`,
      );
    const files =
      typeof migrationFiles === "function"
        ? await migrationFiles()
        : await migrationFiles;
    if (
      !Array.isArray(files) ||
      files.length < 1 ||
      files.length > 10000 ||
      migrationSupportFiles.length > 16000
    )
      throw new Error(`${label} baseline bundle exceeds its boundary.`);
    const receipts: Record<string, { sha256: string }> = {};
    const all = new Map<string, { sha256: string; bytes: number }>();
    let codeBytes = 0;
    for (const file of [...files, ...migrationSupportFiles]) {
      const content = file.content;
      if (
        typeof file.filename !== "string" ||
        file.filename.length > 3072 ||
        file.filename
          .split("/")
          .some(
            (part: string) =>
              !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,190}$/u.test(part) ||
              ["node_modules", "notes", "package.json"].includes(part),
          ) ||
        all.has(file.filename) ||
        (typeof content !== "string" && !Buffer.isBuffer(content))
      )
        throw new Error(`${label} baseline code path or bytes are invalid.`);
      const bytes = Buffer.byteLength(content);
      if (bytes > 8 * 1024 * 1024 || (codeBytes += bytes) > 64 * 1024 * 1024)
        throw new Error(`${label} baseline code byte boundary exceeded.`);
      const sha256 = createHash("sha256").update(content).digest("hex");
      if (file.fileSha256 !== sha256)
        throw new Error(`${label} baseline code checksum is invalid.`);
      all.set(file.filename, { sha256, bytes });
      if (
        !file.filename.includes("/") &&
        (profile.kind === "knex" || profile.migrationFile.test(file.filename))
      )
        receipts[file.filename] = { sha256 };
    }
    const history = profile.verifyBaselineHistory({
      binding: metadata.nativeMigrations,
      history: metadata[profile.historyKey],
      cutoff: metadata.migrationCutoff,
      migrations: receipts,
      historySha256: metadata.migrationHistorySha256,
    });
    if (
      history.files.length !== all.size ||
      history.files.some(
        (f) =>
          all.get(f.filename)?.sha256 !== f.fileSha256 ||
          all.get(f.filename)?.bytes !== f.bytes,
      ) ||
      files.some(
        (f) =>
          f.filename.includes("/") ||
          (profile.kind === "typeorm" &&
            !profile.migrationFile.test(f.filename)),
      ) ||
      migrationSupportFiles.some(
        (f) =>
          !f.filename.includes("/") &&
          (profile.kind === "knex" || profile.migrationFile.test(f.filename)),
      )
    )
      throw new Error(`${label} baseline code bundle is not exact.`);
    preparedNativeFiles = files;
  } else if (migrationSupportFiles.length)
    throw new Error(
      "Code support files require the isolated Knex baseline format.",
    );
  else if (metadata.nativeMigrations?.kind === "drizzle") {
    const binding = parseNativeMigrationBinding(metadata.nativeMigrations);
    if (migrationLock !== undefined || !migrationJournal)
      throw new Error(
        "Drizzle baseline requires its exact raw journal and no Prisma lock.",
      );
    const files =
      typeof migrationFiles === "function"
        ? await migrationFiles()
        : await migrationFiles;
    if (!Array.isArray(files) || files.length < 1 || files.length > 10000)
      throw new Error("Drizzle baseline migration bundle is invalid.");
    let migrationBytes = migrationJournal.byteLength;
    const receipts: Record<string, { sha256: string }> = {};
    for (const file of files) {
      if (
        !file ||
        typeof file.filename !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,190}\.sql$/u.test(file.filename) ||
        typeof file.content !== "string" ||
        Object.hasOwn(receipts, file.filename)
      )
        throw new Error("Drizzle baseline migration bundle is invalid.");
      const fileBytes = Buffer.byteLength(file.content);
      migrationBytes += fileBytes;
      if (fileBytes > 8 * 1024 * 1024 || migrationBytes > 64 * 1024 * 1024)
        throw new Error("Drizzle baseline migration byte boundary exceeded.");
      const sha256 = createHash("sha256").update(file.content).digest("hex");
      if (file.fileSha256 !== sha256)
        throw new Error("Drizzle baseline SQL checksum is invalid.");
      receipts[file.filename] = { sha256 };
    }
    verifyDrizzleBaselineHistory({
      binding,
      history: metadata.drizzleHistory,
      historySha256: metadata.migrationHistorySha256,
      cutoff: metadata.migrationCutoff,
      migrations: receipts,
      journal: migrationJournal,
    });
    preparedNativeFiles = files;
  } else if (
    metadata.nativeMigrations?.kind !== "prisma8" &&
    typeof metadata.migrationCutoff !== "string"
  )
    throw new Error(
      "Legacy and Prisma baseline cutoffs must retain timestamp identities.",
    );
  const root = assertArtifactRoot(artifactRoot);
  assertGenerationId(generationId);
  if (
    !Array.isArray(expectedTables) ||
    expectedTables.some((name) => !relationPattern.test(name)) ||
    new Set(expectedTables).size !== expectedTables.length
  ) {
    throw new Error(
      "Rehearsal expected table names are invalid or duplicated.",
    );
  }
  const expectedTableSet = new Set(expectedTables);
  await verifyNoSymlink(root, "The Rehearsal artifact root");
  ensureArtifactDirectory(root);
  const generationsRoot = assertInsideRoot(
    root,
    join(root, generationsDirectoryName),
  );
  await verifyNoSymlink(generationsRoot, "The Rehearsal generations directory");
  await mkdir(generationsRoot, { recursive: true, mode: 0o700 });

  const finalDirectory = assertInsideRoot(
    root,
    join(generationsRoot, generationId),
  );
  const buildDirectory = assertInsideRoot(
    root,
    join(
      root,
      `${buildPrefix}${generationId}-${randomBytes(4).toString("hex")}`,
    ),
  );
  const dataPath = join(buildDirectory, "sanitized-data.ndjson");
  let dataHandle: FileHandle | null = null;
  let finalCreated = false;
  let rowCount = 0;
  const tableCounts = new Map(expectedTables.map((name) => [name, 0]));
  const dataHash = createHash("sha256");

  try {
    await mkdir(buildDirectory, { mode: 0o700 });
    dataHandle = await open(dataPath, "wx", 0o600);
    for await (const record of records) {
      if (!isBaselineRecord(record)) {
        throw new Error("A sanitized baseline record has an invalid shape.");
      }
      const key = relationKey(record.schema ?? "public", record.table);
      if (expectedTableSet.size && !expectedTableSet.has(key)) {
        throw new Error(`The baseline stream exposed unexpected table ${key}.`);
      }
      const line = `${JSON.stringify(record)}\n`;
      dataHash.update(line);
      await dataHandle.write(line, null, "utf8");
      rowCount += 1;
      tableCounts.set(key, (tableCounts.get(key) ?? 0) + 1);
    }
    await dataHandle.sync();
    await dataHandle.close();
    dataHandle = null;
    await chmod(dataPath, 0o400);
    let schemaReceipt: ContentReceipt | undefined;
    if (schemaSql !== null) {
      if (typeof schemaSql !== "string" || schemaSql.length === 0) {
        throw new Error("A Rehearsal production schema snapshot is invalid.");
      }
      const schemaPath = join(buildDirectory, "production-schema.sql");
      await writeImmutableFile(schemaPath, schemaSql);
      schemaReceipt = {
        sha256: createHash("sha256").update(schemaSql).digest("hex"),
        bytes: Buffer.byteLength(schemaSql),
      };
    }

    const resolvedMigrationFiles =
      preparedNativeFiles ??
      (typeof migrationFiles === "function"
        ? await migrationFiles()
        : await migrationFiles);
    if (!Array.isArray(resolvedMigrationFiles)) {
      throw new Error("Rehearsal migration source must be an array.");
    }
    if (
      metadata.nativeMigrations?.kind === "prisma8" &&
      resolvedMigrationFiles.length !== 0
    )
      throw new Error(
        "Prisma 8 baseline accepts compiled files only, without a legacy SQL bundle.",
      );
    if (!/^[a-f0-9]{64}$/u.test(metadata.migrationHistorySha256 ?? "")) {
      throw new Error(
        "A Rehearsal baseline requires a migration-history SHA-256.",
      );
    }
    if (metadata.sourceMigrationHistory) {
      const migrationReceipt = createMigrationReplayReceipt({
        files: resolvedMigrationFiles as readonly MigrationSourceEntry[],
        ledger: metadata.sourceMigrationHistory,
      });
      if (migrationReceipt.historySha256 !== metadata.migrationHistorySha256) {
        throw new Error(
          "The Rehearsal baseline migration-history SHA-256 is invalid.",
        );
      }
    }
    const migrationDirectory = join(buildDirectory, "migrations");
    await mkdir(migrationDirectory, { mode: 0o700 });
    const nativeBinding =
      metadata.nativeMigrations === undefined
        ? null
        : parseNativeMigrationBinding(metadata.nativeMigrations);
    if (nativeBinding?.kind === "prisma") {
      if (
        !migrationLock ||
        createHash("sha256").update(migrationLock).digest("hex") !==
          nativeBinding.lockSha256
      )
        throw new Error(
          "Native baseline requires its exact reviewed migration lock.",
        );
      await writeImmutableFile(
        join(migrationDirectory, "migration_lock.toml"),
        migrationLock,
      );
    } else if (nativeBinding?.kind === "drizzle") {
      if (
        migrationLock !== undefined ||
        !migrationJournal ||
        createHash("sha256").update(migrationJournal).digest("hex") !==
          nativeBinding.journalSha256
      )
        throw new Error(
          "Drizzle baseline requires its exact reviewed raw journal.",
        );
      await mkdir(join(migrationDirectory, "meta"), { mode: 0o700 });
      await writeImmutableFile(
        join(migrationDirectory, "meta", "_journal.json"),
        migrationJournal,
      );
    } else if (migrationLock !== undefined || migrationJournal !== undefined)
      throw new Error(
        "Migration lock requires a native-tool baseline binding.",
      );
    const migrationManifest: Record<string, { sha256: string }> = {};
    if (nativeBinding?.kind === "prisma8") {
      for (const entry of metadata.prisma8History!.entries)
        migrationManifest[entry.filename] = { sha256: entry.fileSha256 };
      await writePrisma8BaselineFiles(
        migrationDirectory,
        preparedPrisma8Files!,
        writeImmutableFile,
      );
    }
    for (const migration of nativeBinding?.kind === "prisma8"
      ? []
      : resolvedMigrationFiles) {
      if (
        nativeBinding === null &&
        typeof migration?.filename === "string" &&
        !sqlMigrationNamePattern(metadata.migrationFormat).test(
          migration.filename,
        )
      )
        throw unsupportedBaselineMigrationName(
          migration.filename,
          metadata.migrationFormat,
        );
      if (
        !migration ||
        !(
          nativeBinding?.kind === "prisma"
            ? /^\d{14}_[A-Za-z0-9][A-Za-z0-9_-]{0,190}\/migration\.sql$/u
            : nativeBinding?.kind === "knex" ||
                nativeBinding?.kind === "typeorm"
              ? isolatedToolProfile(nativeBinding.kind).migrationFile
              : nativeBinding?.kind === "drizzle"
                ? /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}\.sql$/u
                : sqlMigrationNamePattern(metadata.migrationFormat)
        ).test(migration.filename) ||
        typeof migration.content !== "string" ||
        Object.hasOwn(migrationManifest, migration.filename)
      ) {
        throw new Error("A Rehearsal migration bundle entry is invalid.");
      }
      const contentHash = createHash("sha256")
        .update(migration.content)
        .digest("hex");
      if (migration.fileSha256 && migration.fileSha256 !== contentHash) {
        throw new Error(
          `Rehearsal migration source checksum mismatch for ${migration.filename}.`,
        );
      }
      if (nativeBinding?.kind === "prisma")
        await mkdir(dirname(join(migrationDirectory, migration.filename)), {
          mode: 0o700,
        });
      await writeImmutableFile(
        join(migrationDirectory, migration.filename),
        migration.content,
      );
      migrationManifest[migration.filename] = { sha256: contentHash };
    }
    if (nativeBinding?.kind === "knex" || nativeBinding?.kind === "typeorm") {
      const profile = isolatedToolProfile(nativeBinding.kind);
      for (const file of migrationSupportFiles) {
        const target = join(migrationDirectory, file.filename);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await writeImmutableFile(target, file.content);
      }
      const inventory = await profile.readInventory(
        pathToFileURL(`${migrationDirectory}/`),
      );
      profile.verifyBaselineHistory({
        binding: nativeBinding,
        history: metadata[profile.historyKey],
        cutoff: metadata.migrationCutoff,
        migrations: migrationManifest,
        historySha256: metadata.migrationHistorySha256,
      });
      if (
        inventory.bundleSha256 !== nativeBinding.bundleSha256 ||
        JSON.stringify(inventory.entries) !==
          JSON.stringify(metadata[profile.historyKey]?.entries)
      )
        throw new Error(`${profile.label} baseline code differs from receipt.`);
    }
    if (nativeBinding?.kind === "prisma") {
      const inventory = await readPrismaMigrationInventory(
        pathToFileURL(`${migrationDirectory}/`),
      );
      if (
        inventory.binding.lockSha256 !== nativeBinding.lockSha256 ||
        inventory.entries.length !== Object.keys(migrationManifest).length ||
        inventory.entries.some(
          (entry) =>
            migrationManifest[entry.filename]?.sha256 !== entry.fileSha256,
        )
      )
        throw new Error(
          "Native baseline files do not match the exact manifest.",
        );
    }
    if (nativeBinding?.kind === "drizzle") {
      const inventory = await readDrizzleMigrationInventory(
        pathToFileURL(`${migrationDirectory}/`),
      );
      verifyDrizzleBaselineHistory({
        binding: nativeBinding,
        history: metadata.drizzleHistory,
        historySha256: metadata.migrationHistorySha256,
        cutoff: metadata.migrationCutoff,
        migrations: migrationManifest,
        journal: migrationJournal!,
      });
      if (
        JSON.stringify(metadata.drizzleHistory?.entries) !==
        JSON.stringify(inventory.entries)
      )
        throw new Error(
          "Drizzle native inventory differs from baseline history.",
        );
    }

    const assetManifest: Record<string, StorageAssetReceipt> = {};
    let totalAssetBytes = 0;
    for await (const asset of assets) {
      if (
        !asset ||
        typeof asset.bucket !== "string" ||
        typeof asset.objectPath !== "string" ||
        (!Buffer.isBuffer(asset.content) && !isByteStream(asset.content))
      ) {
        throw new Error("A Rehearsal Storage asset has an invalid shape.");
      }
      const relativePath = assetRelativePath(asset.bucket, asset.objectPath);
      if (Object.hasOwn(assetManifest, relativePath)) {
        throw new Error(`Duplicate Rehearsal Storage asset: ${relativePath}.`);
      }
      const target = assertInsideRoot(
        buildDirectory,
        join(buildDirectory, relativePath),
      );
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const handle = await open(target, "wx", 0o600);
      const hash = createHash("sha256");
      let bytes = 0;
      try {
        const chunks = Buffer.isBuffer(asset.content)
          ? [asset.content]
          : asset.content;
        for await (const chunk of chunks) {
          const buffer = Buffer.from(chunk);
          bytes += buffer.length;
          totalAssetBytes += buffer.length;
          if (
            bytes > maximumAssetBytes ||
            totalAssetBytes > maximumTotalAssetBytes
          ) {
            throw new Error(
              "The Rehearsal Storage asset boundary was exceeded.",
            );
          }
          hash.update(buffer);
          await handle.write(buffer);
        }
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(target, 0o400);
      assetManifest[relativePath] = {
        sha256: hash.digest("hex"),
        bytes,
        bucket: asset.bucket,
        objectPath: asset.objectPath,
        contentType: asset.contentType ?? "application/octet-stream",
      };
    }

    const dataSha256 = dataHash.digest("hex");
    let shapeReceipt: ContentReceipt | undefined;
    if (shapeEvidence) {
      verifyBaselineShapeEvidence(shapeEvidence, {
        generationId,
        baselineDataSha256: dataSha256,
        privacyPolicySha256: metadata.sanitizationPolicySha256,
        ...(typeof metadata.sourceSchemaSha256 === "string"
          ? { sourceSchemaSha256: metadata.sourceSchemaSha256 }
          : {}),
      });
      const content = canonicalJson(shapeEvidence);
      shapeReceipt = {
        sha256: createHash("sha256").update(content).digest("hex"),
        bytes: Buffer.byteLength(content),
      };
      await writeImmutableFile(
        join(buildDirectory, "shape-evidence.json"),
        content,
      );
    }
    const manifest: BaselineManifest = {
      ...metadata,
      formatVersion: metadata.mysql
        ? mysqlBaselineFormatFor(nativeBinding?.kind)
        : nativeBinding?.kind === "prisma8"
          ? 7
          : nativeBinding?.kind === "knex"
            ? 5
            : nativeBinding?.kind === "typeorm"
              ? 8
              : nativeBinding?.kind === "drizzle"
                ? 4
                : nativeBinding
                  ? 3
                  : schemaReceipt
                    ? 2
                    : 1,
      generationId,
      rowCount,
      tableCounts: Object.fromEntries([...tableCounts].sort()),
      files: {
        "sanitized-data.ndjson": {
          sha256: dataSha256,
          rows: rowCount,
        },
        ...(schemaReceipt ? { "production-schema.sql": schemaReceipt } : {}),
        ...(shapeReceipt ? { "shape-evidence.json": shapeReceipt } : {}),
      },
      storageAssets: assetManifest,
      migrations: migrationManifest,
    };
    if (!mysqlBaselineShapeIsConsistent(manifest))
      throw new Error(
        "A MySQL or MariaDB baseline carries SQL migrations (plain, Prisma or Drizzle files) or Knex or TypeORM migrations made for its engine, and rows, with a valid engine block.",
      );
    await writeImmutableFile(
      join(buildDirectory, "baseline-manifest.json"),
      canonicalJson(manifest),
    );
    await rename(buildDirectory, finalDirectory);
    finalCreated = true;
    // Files stay read-only, but directories stay owner-writable so ordinary tools
    // can delete a generation. Every use re-verifies names and checksums against
    // the manifest, so directory modes are not the integrity boundary.

    if (activate) {
      await activateBaselineGeneration({
        artifactRoot: root,
        generationId,
      });
    }
    return manifest;
  } catch (error) {
    let cleanupFailure: unknown;
    if (dataHandle) await dataHandle.close().catch(() => undefined);
    await makeArtifactTreeWritable(buildDirectory).catch(() => undefined);
    await rm(buildDirectory, { recursive: true, force: true }).catch(
      (cleanupError) => {
        cleanupFailure = cleanupError;
      },
    );
    if (finalCreated) {
      await makeArtifactTreeWritable(finalDirectory).catch(() => undefined);
      await rm(finalDirectory, { recursive: true, force: true }).catch(
        (cleanupError) => {
          cleanupFailure ??= cleanupError;
        },
      );
    }
    if (
      cleanupFailure &&
      error &&
      (typeof error === "object" || typeof error === "function")
    ) {
      try {
        Object.defineProperty(error, "cleanupError", {
          value: cleanupFailure,
          enumerable: false,
        });
      } catch {
        // Preserve the preparation failure even when its Error is immutable.
      }
    }
    throw error;
  }
};

export const activateBaselineGeneration = async ({
  artifactRoot,
  generationId,
}: {
  artifactRoot: string;
  generationId: string;
}): Promise<BaselineManifest> => {
  const root = assertArtifactRoot(artifactRoot);
  assertGenerationId(generationId);
  const generationDirectory = assertInsideRoot(
    root,
    join(root, generationsDirectoryName, generationId),
  );
  const manifest = parseManifest(
    await readFile(join(generationDirectory, "baseline-manifest.json"), "utf8"),
  );
  if (manifest.generationId !== generationId) {
    throw new Error(
      "The staged baseline identifier does not match its manifest.",
    );
  }
  const temporaryLink = assertInsideRoot(
    root,
    join(root, `.current-${randomBytes(4).toString("hex")}`),
  );
  await symlink(join(generationsDirectoryName, generationId), temporaryLink);
  await rename(temporaryLink, join(root, currentLinkName));
  return manifest;
};

export const removeStagedBaselineGeneration = async ({
  artifactRoot,
  generationId,
}: {
  artifactRoot: string;
  generationId: string;
}): Promise<void> => {
  const root = assertArtifactRoot(artifactRoot);
  assertGenerationId(generationId);
  try {
    const active = await resolveActiveBaselinePaths({ artifactRoot: root });
    if (basename(active.generationDirectory) === generationId) {
      throw new Error(
        "Refusing to remove the active Rehearsal baseline generation.",
      );
    }
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
  }
  const target = assertInsideRoot(
    root,
    join(root, generationsDirectoryName, generationId),
  );
  await verifyNoSymlink(target, "A staged Rehearsal baseline generation");
  await makeArtifactTreeWritable(target);
  await rm(target, { recursive: true, force: true });
};

export const resolveActiveBaselinePaths = async ({
  artifactRoot,
}: {
  artifactRoot: string;
}): Promise<ActiveBaselinePaths> => {
  const root = assertArtifactRoot(artifactRoot);
  const pointer = join(root, currentLinkName);
  let currentTarget: string;
  try {
    currentTarget = await readlink(pointer);
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
    // Callers treat ENOENT as "no baseline"; keep the code and replace only the raw
    // text. Non-enumerable fields stay out of Node's printed error.
    throw Object.defineProperties(
      new Error(
        "No Rehearsal baseline has been created yet. Create one with rehearsal baseline create --records=<records> --ledger=<ledger>, then run rehearsal doctor.",
      ),
      {
        code: { value: "ENOENT" },
        syscall: { value: "readlink" },
        path: { value: pointer },
      },
    );
  }
  const generationDirectory = resolve(root, currentTarget);
  assertInsideRoot(root, generationDirectory);
  if (dirname(generationDirectory) !== join(root, generationsDirectoryName)) {
    throw new Error(
      "The active Rehearsal baseline points outside generations.",
    );
  }
  return {
    artifactRoot: root,
    generationDirectory,
    dataPath: join(generationDirectory, "sanitized-data.ndjson"),
    manifestPath: join(generationDirectory, "baseline-manifest.json"),
    migrationsDirectory: join(generationDirectory, "migrations"),
    schemaPath: join(generationDirectory, "production-schema.sql"),
  };
};

export const inspectBaselineGenerations = async ({
  artifactRoot,
}: {
  artifactRoot: string;
}): Promise<readonly BaselineGenerationSummary[]> => {
  const root = assertArtifactRoot(artifactRoot);
  const active = basename(
    (await resolveActiveBaselinePaths({ artifactRoot: root }))
      .generationDirectory,
  );
  const generationsRoot = join(root, generationsDirectoryName);
  await verifyNoSymlink(generationsRoot, "The Rehearsal generations directory");
  const entries = await readdir(generationsRoot, { withFileTypes: true });
  if (entries.length > 1_000) {
    throw new Error("The Rehearsal baseline generation limit was exceeded.");
  }
  const summaries: BaselineGenerationSummary[] = [];
  for (const entry of entries.sort((left, right) =>
    right.name.localeCompare(left.name),
  )) {
    if (!entry.isDirectory() || !generationPattern.test(entry.name)) continue;
    const generationDirectory = assertInsideRoot(
      root,
      join(generationsRoot, entry.name),
    );
    await verifyNoSymlink(
      generationDirectory,
      "A Rehearsal baseline generation",
    );
    const manifest = parseManifest(
      await readFile(
        join(generationDirectory, "baseline-manifest.json"),
        "utf8",
      ),
    );
    if (
      manifest.generationId !== entry.name ||
      ![1, 2, 3, 4, 5, 7, 8, 9, 10, 11].includes(manifest.formatVersion) ||
      !mysqlBaselineShapeIsConsistent(manifest) ||
      [3, 4, 5, 7, 8, 10, 11].includes(manifest.formatVersion) !==
        (manifest.nativeMigrations !== undefined) ||
      [5, 10].includes(manifest.formatVersion) !==
        (manifest.nativeMigrations?.kind === "knex") ||
      [8, 11].includes(manifest.formatVersion) !==
        (manifest.nativeMigrations?.kind === "typeorm") ||
      (manifest.formatVersion === 4) !==
        (manifest.nativeMigrations?.kind === "drizzle") ||
      (manifest.formatVersion === 7) !==
        (manifest.nativeMigrations?.kind === "prisma8") ||
      !Number.isSafeInteger(manifest.rowCount) ||
      manifest.rowCount < 0 ||
      !isObject(manifest.tableCounts) ||
      !isObject(manifest.migrations) ||
      !isObject(manifest.storageAssets) ||
      (typeof manifest.migrationCutoff !== "string" &&
        ![4, 5, 7, 8, 10, 11].includes(manifest.formatVersion))
    ) {
      throw new Error(
        `Rehearsal baseline generation ${entry.name} has an invalid manifest.`,
      );
    }
    summaries.push({
      generationId: entry.name,
      createdAt: generationCreatedAt(entry.name),
      active: entry.name === active,
      formatVersion: manifest.formatVersion,
      ...(manifest.nativeMigrations !== undefined
        ? {
            nativeMigrations: parseNativeMigrationBinding(
              manifest.nativeMigrations,
            ),
          }
        : {}),
      rowCount: manifest.rowCount,
      tableCount: Object.keys(manifest.tableCounts).length,
      migrationCount: Object.keys(manifest.migrations).length,
      migrationCutoff: manifest.migrationCutoff,
      storageAssetCount: Object.keys(manifest.storageAssets).length,
    });
  }
  if (!summaries.some(({ active: isActive }) => isActive)) {
    throw new Error("The active Rehearsal baseline generation is unavailable.");
  }
  return Object.freeze(summaries.map((summary) => Object.freeze(summary)));
};

export const verifyActiveBaseline = async ({
  artifactRoot,
}: {
  artifactRoot: string;
}): Promise<BaselineManifest> => {
  const paths = await resolveActiveBaselinePaths({ artifactRoot });
  const { generationDirectory } = paths;
  const manifest = parseManifest(await readFile(paths.manifestPath, "utf8"));
  if (
    ![1, 2, 3, 4, 5, 7, 8, 9, 10, 11].includes(manifest.formatVersion) ||
    !mysqlBaselineShapeIsConsistent(manifest) ||
    [3, 4, 5, 7, 8, 10, 11].includes(manifest.formatVersion) !==
      (manifest.nativeMigrations !== undefined) ||
    [5, 10].includes(manifest.formatVersion) !==
      (manifest.nativeMigrations?.kind === "knex") ||
    [8, 11].includes(manifest.formatVersion) !==
      (manifest.nativeMigrations?.kind === "typeorm") ||
    (manifest.formatVersion === 4) !==
      (manifest.nativeMigrations?.kind === "drizzle") ||
    (manifest.formatVersion === 7) !==
      (manifest.nativeMigrations?.kind === "prisma8")
  )
    throw new Error("Unsupported or inconsistent Rehearsal baseline format.");
  assertGenerationId(manifest.generationId);
  if (basename(generationDirectory) !== manifest.generationId) {
    throw new Error(
      "The active Rehearsal baseline identifier does not match its path.",
    );
  }
  const data = await readFile(paths.dataPath);
  const actualHash = createHash("sha256").update(data).digest("hex");
  if (actualHash !== manifest.files?.["sanitized-data.ndjson"]?.sha256) {
    throw new Error("The active Rehearsal baseline data checksum is invalid.");
  }
  if (manifest.files?.["shape-evidence.json"]) {
    const { bytes: shapeBytes, value: shapeValue } = await readBoundedShapeJson(
      join(generationDirectory, "shape-evidence.json"),
      { root: paths.artifactRoot },
    );
    const receipt = manifest.files["shape-evidence.json"];
    if (
      !receipt ||
      shapeBytes.length > 1024 * 1024 ||
      shapeBytes.length !== receipt.bytes ||
      createHash("sha256").update(shapeBytes).digest("hex") !== receipt.sha256
    ) {
      throw new Error(
        "The active Rehearsal shape-evidence checksum is invalid.",
      );
    }
    verifyBaselineShapeEvidence(shapeValue, {
      generationId: manifest.generationId,
      baselineDataSha256: actualHash,
      privacyPolicySha256: manifest.sanitizationPolicySha256,
      ...(typeof manifest.sourceSchemaSha256 === "string"
        ? { sourceSchemaSha256: manifest.sourceSchemaSha256 }
        : {}),
    });
  }
  if (manifest.files?.["production-schema.sql"]) {
    const schema = await readFile(paths.schemaPath);
    const receipt = manifest.files["production-schema.sql"];
    if (receipt === undefined || receipt.bytes === undefined) {
      throw new Error(
        "The active Rehearsal production schema receipt is invalid.",
      );
    }
    if (
      schema.length !== receipt.bytes ||
      createHash("sha256").update(schema).digest("hex") !== receipt.sha256
    ) {
      throw new Error(
        "The active Rehearsal production schema checksum is invalid.",
      );
    }
  }
  const migrationDirectory = paths.migrationsDirectory;
  const expectedMigrationNames = Object.keys(manifest.migrations ?? {}).sort();
  const nativeBinding =
    manifest.nativeMigrations === undefined
      ? null
      : parseNativeMigrationBinding(manifest.nativeMigrations);
  const nativeInventory =
    nativeBinding?.kind === "prisma"
      ? await readPrismaMigrationInventory(
          pathToFileURL(`${migrationDirectory}/`),
        )
      : null;
  if (
    nativeBinding?.kind === "prisma" &&
    nativeInventory?.binding.lockSha256 !== nativeBinding.lockSha256
  )
    throw new Error("Native baseline migration lock changed.");
  const isolatedProfile =
    nativeBinding?.kind === "knex" || nativeBinding?.kind === "typeorm"
      ? isolatedToolProfile(nativeBinding.kind)
      : null;
  const isolatedInventory = isolatedProfile
    ? await isolatedProfile.readInventory(
        pathToFileURL(`${migrationDirectory}/`),
      )
    : null;
  if (isolatedProfile && isolatedInventory) {
    isolatedProfile.verifyBaselineHistory({
      binding: nativeBinding,
      history: manifest[isolatedProfile.historyKey],
      cutoff: manifest.migrationCutoff,
      migrations: manifest.migrations,
      historySha256: manifest.migrationHistorySha256,
    });
    if (
      isolatedInventory.bundleSha256 !==
        (nativeBinding as IsolatedMigrationBinding).bundleSha256 ||
      JSON.stringify(isolatedInventory.files) !==
        JSON.stringify(manifest[isolatedProfile.historyKey]?.files)
    )
      throw new Error(`${isolatedProfile.label} baseline code bundle changed.`);
  }
  let drizzleJournal: Buffer | undefined;
  const drizzleInventory =
    nativeBinding?.kind === "drizzle"
      ? await readDrizzleMigrationInventory(
          pathToFileURL(`${migrationDirectory}/`),
          {
            onBytes: (filename, bytes) => {
              if (filename === "meta/_journal.json") drizzleJournal = bytes;
            },
          },
        )
      : null;
  if (drizzleInventory) {
    if (!drizzleJournal)
      throw new Error("Drizzle baseline journal observation is missing.");
    verifyDrizzleBaselineHistory({
      binding: nativeBinding,
      history: manifest.drizzleHistory,
      historySha256: manifest.migrationHistorySha256,
      cutoff: manifest.migrationCutoff,
      migrations: manifest.migrations,
      journal: drizzleJournal,
    });
    if (
      JSON.stringify(manifest.drizzleHistory?.entries) !==
      JSON.stringify(drizzleInventory.entries)
    )
      throw new Error("Drizzle baseline native inventory changed.");
  }
  const prisma8Inventory =
    nativeBinding?.kind === "prisma8"
      ? verifyPrisma8BaselineHistory({
          binding: nativeBinding,
          history: manifest.prisma8History,
          cutoff: manifest.migrationCutoff,
          migrations: manifest.migrations,
          files: await readPrisma8CompiledFiles(
            pathToFileURL(`${migrationDirectory}/`),
          ),
          historySha256: manifest.migrationHistorySha256,
        })
      : null;
  const actualMigrationNames = prisma8Inventory
    ? prisma8Inventory.entries.map((e) => e.filename).sort()
    : isolatedInventory
      ? isolatedInventory.entries.map((e) => e.filename).sort()
      : drizzleInventory
        ? drizzleInventory.entries.map((entry) => entry.filename).sort()
        : nativeInventory
          ? nativeInventory.entries.map((entry) => entry.filename).sort()
          : (await readdir(migrationDirectory)).sort();
  const nativeChecksums = prisma8Inventory
    ? new Map(prisma8Inventory.entries.map((e) => [e.filename, e.fileSha256]))
    : isolatedInventory
      ? new Map(
          isolatedInventory.entries.map((e) => [e.filename, e.fileSha256]),
        )
      : drizzleInventory
        ? new Map(
            drizzleInventory.entries.map((entry) => [
              entry.filename,
              entry.hash,
            ]),
          )
        : nativeInventory
          ? new Map(
              nativeInventory.entries.map((entry) => [
                entry.filename,
                entry.fileSha256,
              ]),
            )
          : null;
  if (expectedMigrationNames.join("\0") !== actualMigrationNames.join("\0")) {
    throw new Error("The active Rehearsal migration bundle is not exact.");
  }
  for (const filename of expectedMigrationNames) {
    if (
      !(
        nativeBinding?.kind === "prisma8"
          ? /^app\/[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/u
          : nativeBinding?.kind === "prisma"
            ? /^\d{14}_[A-Za-z0-9][A-Za-z0-9_-]{0,190}\/migration\.sql$/u
            : nativeBinding?.kind === "knex" ||
                nativeBinding?.kind === "typeorm"
              ? isolatedToolProfile(nativeBinding.kind).migrationFile
              : nativeBinding?.kind === "drizzle"
                ? /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}\.sql$/u
                : sqlMigrationNamePattern(manifest.migrationFormat)
      ).test(filename)
    ) {
      throw new Error("The active Rehearsal migration manifest is invalid.");
    }
    // Native inventory already hashed bounded, no-follow inputs through held
    // file descriptors. A second ordinary read would discard that boundary.
    const migrationHash = nativeChecksums
      ? nativeChecksums.get(filename)
      : createHash("sha256")
          .update(await readFile(join(migrationDirectory, filename)))
          .digest("hex");
    if (migrationHash !== manifest.migrations[filename]?.sha256) {
      throw new Error(
        `The active Rehearsal migration checksum is invalid for ${filename}.`,
      );
    }
  }
  for (const [relativePath, receipt] of Object.entries(
    manifest.storageAssets ?? {},
  )) {
    if (
      relativePath !== assetRelativePath(receipt.bucket, receipt.objectPath)
    ) {
      throw new Error("The active Rehearsal Storage manifest path is invalid.");
    }
    const assetPath = assertInsideRoot(
      generationDirectory,
      join(generationDirectory, relativePath),
    );
    const asset = await readFile(assetPath);
    if (
      asset.length !== receipt.bytes ||
      createHash("sha256").update(asset).digest("hex") !== receipt.sha256
    ) {
      throw new Error(
        `The active Rehearsal Storage checksum is invalid for ${relativePath}.`,
      );
    }
  }
  return manifest;
};

export const listIncompleteBaselineBuilds = async ({
  artifactRoot,
}: {
  artifactRoot: string;
}): Promise<string[]> => {
  const root = assertArtifactRoot(artifactRoot);
  try {
    return (await readdir(root)).filter((name) => name.startsWith(buildPrefix));
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return [];
    throw error;
  }
};

export const planBaselineGenerationPrune = async ({
  artifactRoot,
  retain = 1,
}: {
  artifactRoot: string;
  retain?: number;
}): Promise<BaselinePrunePlan> => {
  const root = assertArtifactRoot(artifactRoot);
  if (!Number.isSafeInteger(retain) || retain < 1) {
    throw new Error("Rehearsal baseline retention must be a positive integer.");
  }
  const active = await resolveActiveBaselinePaths({ artifactRoot: root });
  const generationsRoot = join(root, generationsDirectoryName);
  await verifyNoSymlink(generationsRoot, "The Rehearsal generations directory");
  const entries = await readdir(generationsRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      !generationPattern.test(entry.name)
    ) {
      throw new Error(
        `Refusing to prune an unexpected Rehearsal generation entry: ${entry.name}`,
      );
    }
  }
  const activeName = basename(active.generationDirectory);
  const retained = new Set(
    [
      activeName,
      ...entries
        .map((entry) => entry.name)
        .sort()
        .reverse(),
    ]
      .filter((name, index, values) => values.indexOf(name) === index)
      .slice(0, retain),
  );
  const removed = entries
    .map((entry) => entry.name)
    .filter((name) => !retained.has(name))
    .sort();
  return { retained: [...retained], removed };
};

export const planBaselineReplacementPrune = async ({
  artifactRoot,
  retain = 1,
}: {
  artifactRoot: string;
  retain?: number;
}): Promise<{
  retainedAfterReplacement: string[];
  removedAfterReplacement: string[];
}> => {
  const root = assertArtifactRoot(artifactRoot);
  if (!Number.isSafeInteger(retain) || retain < 1) {
    throw new Error("Rehearsal baseline retention must be a positive integer.");
  }
  await resolveActiveBaselinePaths({ artifactRoot: root });
  const generationsRoot = join(root, generationsDirectoryName);
  await verifyNoSymlink(generationsRoot, "The Rehearsal generations directory");
  const entries = await readdir(generationsRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      !generationPattern.test(entry.name)
    ) {
      throw new Error(
        `Refusing to plan replacement around an unexpected Rehearsal generation entry: ${entry.name}`,
      );
    }
  }
  const current = entries
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const retained = current.slice(0, Math.max(0, retain - 1));
  const retainedSet = new Set(retained);
  return {
    retainedAfterReplacement: retained,
    removedAfterReplacement: current
      .filter((name) => !retainedSet.has(name))
      .sort(),
  };
};

export const pruneBaselineGenerations = async ({
  artifactRoot,
  retain = 1,
  expectedRemoved,
}: {
  artifactRoot: string;
  retain?: number;
  expectedRemoved?: readonly string[];
}): Promise<BaselinePrunePlan> => {
  const root = assertArtifactRoot(artifactRoot);
  const plan = await planBaselineGenerationPrune({
    artifactRoot: root,
    retain,
  });
  const generationsRoot = join(root, generationsDirectoryName);
  if (
    expectedRemoved &&
    (expectedRemoved.length !== plan.removed.length ||
      expectedRemoved.some((name, index) => name !== plan.removed[index]))
  ) {
    throw new Error(
      "Rehearsal baseline generations changed after the cleanup preview.",
    );
  }
  for (const name of plan.removed) {
    const active = await resolveActiveBaselinePaths({ artifactRoot: root });
    if (basename(active.generationDirectory) === name) {
      throw new Error(
        "Refusing to prune the active Rehearsal baseline generation.",
      );
    }
    const target = assertInsideRoot(
      generationsRoot,
      join(generationsRoot, name),
    );
    await verifyNoSymlink(target, "A Rehearsal baseline generation");
    await makeArtifactTreeWritable(target);
    await rm(target, { recursive: true, force: true });
  }
  return plan;
};

export const removeBaselineArtifactRoot = async ({
  artifactRoot,
}: {
  artifactRoot: string;
}): Promise<void> => {
  const root = assertArtifactRoot(artifactRoot);
  await verifyNoSymlink(root, "The Rehearsal artifact root");
  await makeArtifactTreeWritable(root);
  await rm(root, { recursive: true, force: true });
};
