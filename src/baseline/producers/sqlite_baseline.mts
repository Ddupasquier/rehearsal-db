/** A separate SQLite format: fresh sanitized database, exact SQL history, private generations. */
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import { runtimeConfigurationSha256 } from "../../runtime/lifecycle/configuration_binding.mjs";
import { ensureArtifactDirectory } from "../../shared/artifact_directory.mjs";
import { getOperationCancellationSignal } from "../../shared/cancellation.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { draftLocation } from "./draft_location.mjs";
import {
  sqliteError,
  sqliteFileIdentity,
  sqliteOwnedDirectory,
  sqlitePathExists,
  sqliteProjectPath,
  sqliteSha256,
  readSqliteBytes,
  readSqliteJson,
  parseSqliteJson,
  writeSqliteJson,
  assertSqliteFile,
  unlinkSqliteFile,
  type SqliteFileIdentity,
} from "../../targets/sqlite/sqlite_files.mjs";
import {
  DRIZZLE_JOURNAL,
  DRIZZLE_JOURNAL_MAXIMUM_BYTES,
} from "../../runtime/migrations/formats/drizzle_sqlite_format.mjs";
import {
  PRISMA_LOCK_FILE,
  PRISMA_LOCK_MAXIMUM_BYTES,
  prismaMissingMigrationFile,
} from "../../runtime/migrations/formats/prisma_sqlite_format.mjs";
import { isQualifiedSqliteVersion } from "../../targets/sqlite/sqlite_qualification.mjs";
import type { QualifiedSqliteVersion } from "../../targets/sqlite/sqlite_qualification.mjs";
import {
  SqliteWorkerFailure,
  runSqliteWorkerJob,
} from "../../targets/sqlite/sqlite_worker_process.mjs";
import {
  SQLITE_CONSTRAINT_NAMES,
  type SQLitePrivacyPolicy,
  type SqliteWorkerRefusal,
} from "../../targets/sqlite/sqlite_worker_contract.mjs";
import {
  appliedSqliteMigrations,
  assertSqliteToolHistory,
  sqliteWorkerFormat,
} from "../../targets/sqlite/sqlite_migration_format.mjs";
import {
  assertSqliteFormatMigrations,
  isSqliteMigrationFilename,
  sqliteMigrationNames,
} from "../../targets/sqlite/sqlite_migration_names.mjs";
type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;
export interface SqliteHistoryEntry {
  readonly filename: string;
  readonly sha256: string;
}
export interface SqliteMigrationEntry extends SqliteHistoryEntry {
  readonly sql: string;
  readonly version: string;
  readonly name: string;
}
export interface SqliteBaselineManifest {
  readonly formatVersion: 6;
  readonly engine: {
    readonly family: "sqlite";
    readonly service: "sqlite";
    /** The SQLite that created the baseline; any qualified version can restore it. */
    readonly version: QualifiedSqliteVersion;
    readonly driverVersion: 1;
    readonly codecVersion: 1;
  };
  readonly generationId: string;
  readonly createdAt: string;
  readonly sanitizationPolicySha256: string;
  readonly databaseSha256: string;
  readonly databaseIdentity: SqliteFileIdentity;
  readonly schemaSha256: string;
  readonly rowCount: number;
  readonly tableCount: number;
  readonly history: readonly SqliteHistoryEntry[];
  readonly historyEvidence: "owner-declared-current-input-checksums";
}
/**
 * The files a SQLite draft writes, in its config's draft folder. `baseline
 * create` accepts that config's drafted records as a source.
 */
export const SQLITE_DRAFT_FILES = Object.freeze({
  records: "synthetic.sqlite",
  ledger: "sqlite-ledger.json",
});
const generationPattern = /^sqlite-[0-9]{13}-[a-f0-9-]{36}$/u;
const shaPattern = /^[a-f0-9]{64}$/u;
export const readSqliteMigrations = (
  loaded: Loaded,
): readonly SqliteMigrationEntry[] => {
  const path = sqliteProjectPath(
    loaded.projectRoot,
    loaded.paths.migrationDirectory,
  );
  const directoryBefore = fs.lstatSync(path, { bigint: true });
  const names: { name: string; directory: boolean }[] = [];
  const directory = fs.opendirSync(path);
  try {
    for (
      let entry = directory.readSync();
      entry !== null;
      entry = directory.readSync()
    ) {
      names.push({ name: entry.name, directory: entry.isDirectory() });
      if (names.length > 1000)
        throw sqliteError(
          "SQLITE_INPUT_INVALID",
          "SQLite migration inventory exceeds 1,000 files.",
        );
    }
  } finally {
    directory.closeSync();
  }
  const format = loaded.config.sqlite?.migrationFormat;
  // Drizzle lists its migrations in meta/_journal.json and Prisma names its
  // provider in migration_lock.toml; each is read without following links.
  let formatFile: Buffer | null = null;
  if (format?.kind === "drizzle" || format?.kind === "prisma") {
    const file = sqliteProjectPath(
      loaded.projectRoot,
      join(
        path,
        format.kind === "drizzle" ? DRIZZLE_JOURNAL : PRISMA_LOCK_FILE,
      ),
      true,
    );
    if (sqlitePathExists(file)) {
      const identity = sqliteFileIdentity(file);
      formatFile = readSqliteBytes(
        file,
        format.kind === "drizzle"
          ? DRIZZLE_JOURNAL_MAXIMUM_BYTES
          : PRISMA_LOCK_MAXIMUM_BYTES,
      );
      assertSqliteFile(file, identity);
    }
  }
  let totalBytes = 0;
  const entries = sqliteMigrationNames(path, names, format, formatFile).map(
    ({ filename, source: inFolder, version, name }) => {
      // A Prisma migration folder without migration.sql is refused by name.
      if (
        inFolder !== undefined &&
        !sqlitePathExists(
          sqliteProjectPath(loaded.projectRoot, join(path, inFolder), true),
        )
      )
        throw prismaMissingMigrationFile(
          pathToFileURL(`${path}/`),
          inFolder.split("/")[0]!,
        );
      const source = sqliteProjectPath(
        loaded.projectRoot,
        join(path, inFolder ?? filename),
      );
      const identity = sqliteFileIdentity(source);
      const s = fs.lstatSync(source);
      if (s.size > 2 * 1024 * 1024 || totalBytes + s.size > 6 * 1024 * 1024)
        throw sqliteError(
          "SQLITE_INPUT_INVALID",
          "SQLite migrations exceed the 2 MiB file or 6 MiB inventory bound.",
        );
      const bytes = readSqliteBytes(source, 2 * 1024 * 1024);
      totalBytes += bytes.length;
      if (totalBytes > 6 * 1024 * 1024)
        throw sqliteError(
          "SQLITE_INPUT_INVALID",
          "SQLite migration inventory exceeds 6 MiB.",
        );
      assertSqliteFile(source, identity);
      const sql = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { filename, sha256: sqliteSha256(bytes), sql, version, name };
    },
  );
  const directoryAfter = fs.lstatSync(path, { bigint: true });
  if (
    directoryBefore.dev !== directoryAfter.dev ||
    directoryBefore.ino !== directoryAfter.ino ||
    directoryBefore.birthtimeNs !== directoryAfter.birthtimeNs ||
    directoryBefore.ctimeNs !== directoryAfter.ctimeNs
  )
    throw sqliteError(
      "SQLITE_INPUT_INVALID",
      "The SQLite migration directory changed during inspection.",
    );
  // Refuse a file the format's tool would refuse, by name, before any database work.
  assertSqliteFormatMigrations(format, entries);
  return entries;
};

/** Name a missing records or ledger input, with the draft that creates them, instead of a raw lstat failure. */
const sqliteInputPath = (loaded: Loaded, value: string, label: string) => {
  const requested = resolve(loaded.projectRoot, value);
  if (!sqlitePathExists(sqliteProjectPath(loaded.projectRoot, requested, true)))
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "BASELINE_INPUT_INVALID",
      message: `${label} ${JSON.stringify(value)} does not exist.`,
      refused: "No baseline was created and the active baseline is unchanged.",
      suggestions: [
        "Check the path; it is relative to the project root and must name a file inside the project.",
        "`rehearsal baseline draft --through=<migration> --write` creates both files and prints the baseline create command that uses them.",
      ],
    });
  return sqliteProjectPath(loaded.projectRoot, requested);
};

export const createSqliteBaseline = async (
  loaded: Loaded,
  { recordsPath, ledgerPath }: { recordsPath: string; ledgerPath: string },
): Promise<SqliteBaselineManifest> => {
  if (!loaded.config.sqlite || !loaded.paths.sqliteSourceDatabase)
    throw sqliteError(
      "SQLITE_INPUT_INVALID",
      "SQLite configuration is required.",
    );
  const source = sqliteInputPath(loaded, recordsPath, "Records path");
  // The configured source, or the synthetic records `baseline draft` wrote
  // for this config.
  const draftedFile = `${(await draftLocation(loaded)).folder}/${SQLITE_DRAFT_FILES.records}`;
  const drafted = resolve(loaded.projectRoot, draftedFile);
  if (
    source !==
      sqliteProjectPath(
        loaded.projectRoot,
        loaded.paths.sqliteSourceDatabase,
        true,
      ) &&
    (!sqlitePathExists(drafted) ||
      source !== sqliteProjectPath(loaded.projectRoot, drafted))
  )
    throw sqliteError(
      "SQLITE_INPUT_INVALID",
      `The reviewed source must be config.sqlite.sourceDatabase or the drafted ${draftedFile}.`,
    );
  const files = readSqliteMigrations(loaded);
  const ledger = readSqliteJson<unknown>(
    sqliteInputPath(loaded, ledgerPath, "Migration ledger path"),
  );
  if (
    !Array.isArray(ledger) ||
    ledger.length > files.length ||
    ledger.length > 1000
  )
    throw sqliteError(
      "SQLITE_INPUT_INVALID",
      "SQLite baseline history is invalid.",
    );
  const history = ledger.map((value: unknown, index): SqliteHistoryEntry => {
    const v = value as Record<string, unknown> | null;
    if (
      !v ||
      Object.keys(v).sort().join() !== "filename,sha256" ||
      v.filename !== files[index]!.filename ||
      v.sha256 !== files[index]!.sha256
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "SQLite baseline history must match an exact ordered current-file prefix.",
      );
    return { filename: files[index]!.filename, sha256: files[index]!.sha256 };
  });
  const policyPath = sqliteProjectPath(
    loaded.projectRoot,
    loaded.paths.sanitizationPolicy,
  );
  const policyIdentity = sqliteFileIdentity(policyPath);
  const policyBytes = readSqliteBytes(policyPath, 256 * 1024);
  if (policyBytes.length > 256 * 1024)
    throw sqliteError(
      "SQLITE_INPUT_INVALID",
      "SQLite privacy policy exceeds its limit.",
    );
  const policy = parseSqliteJson<SQLitePrivacyPolicy>(policyBytes);
  assertSqliteFile(policyPath, policyIdentity);
  ensureArtifactDirectory(loaded.paths.artifactDirectory);
  const owner = sqliteOwnedDirectory(
    loaded.projectRoot,
    join(loaded.paths.artifactDirectory, "sqlite"),
    loaded.config,
    true,
  );
  const generationId = `sqlite-${Date.now()}-${randomUUID()}`;
  let generation: ReturnType<typeof sqliteOwnedDirectory> | undefined;
  try {
    const free = fs.statfsSync(owner.path, { bigint: true });
    if (
      free.bavail * free.bsize <
      BigInt(loaded.config.sqlite.maximumBytes * 4 + 16 * 1024 * 1024)
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "Insufficient free storage for a bounded SQLite snapshot.",
      );
    generation = sqliteOwnedDirectory(
      loaded.projectRoot,
      join(owner.path, "generations", generationId),
      loaded.config,
      true,
    );
    const database = join(generation.path, "baseline.sqlite");
    const result = await runSqliteWorkerJob(
      {
        operation: "snapshot",
        sourceDatabase: source,
        destinationDatabase: database,
        policy,
        maximumBytes: loaded.config.sqlite.maximumBytes,
        history,
        ...sqliteWorkerFormat(loaded.config.sqlite.migrationFormat),
      },
      {
        timeoutMs: loaded.config.sqlite.timeoutSeconds * 1000,
        ...(getOperationCancellationSignal()
          ? { signal: getOperationCancellationSignal()! }
          : {}),
      },
    );
    owner.assertOwned();
    generation.assertOwned();
    try {
      assertSqliteToolHistory(
        loaded.config.sqlite.migrationFormat,
        result,
        appliedSqliteMigrations(history, files),
        "baseline",
      );
    } catch (error) {
      // The copy is this attempt's own file; remove it so nothing half-made stays.
      try {
        unlinkSqliteFile(database, sqliteFileIdentity(database));
        retireRefusedGeneration(generation);
      } catch {
        /* The mismatch stays the reported failure; the folder is kept for review. */
      }
      throw error;
    }
    assertSqliteFile(policyPath, policyIdentity);
    if (
      sqliteSha256(readSqliteBytes(policyPath, 256 * 1024)) !==
      sqliteSha256(policyBytes)
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "The SQLite privacy policy changed during snapshot creation.",
      );
    if (
      JSON.stringify(
        readSqliteMigrations(loaded).map(({ filename, sha256 }) => ({
          filename,
          sha256,
        })),
      ) !==
      JSON.stringify(
        files.map(({ filename, sha256 }) => ({ filename, sha256 })),
      )
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "SQLite migration inputs changed during snapshot creation.",
      );
    const manifest: SqliteBaselineManifest = {
      formatVersion: 6,
      engine: {
        family: "sqlite",
        service: "sqlite",
        version: result.sqliteVersion,
        driverVersion: 1,
        codecVersion: 1,
      },
      generationId,
      createdAt: new Date().toISOString(),
      sanitizationPolicySha256: sqliteSha256(policyBytes),
      databaseSha256: sqliteSha256(
        readSqliteBytes(database, loaded.config.sqlite.maximumBytes),
      ),
      databaseIdentity: sqliteFileIdentity(database),
      schemaSha256: result.schemaSha256,
      rowCount: result.rowCount,
      tableCount: result.tableCount,
      history,
      historyEvidence: "owner-declared-current-input-checksums",
    };
    const manifestPath = join(generation.path, "baseline-manifest.json");
    writeSqliteJson(manifestPath, manifest, true);
    writeSqliteJson(join(owner.path, "active.json"), {
      version: 1,
      engine: "sqlite",
      generationId,
      manifestSha256: sqliteSha256(readSqliteBytes(manifestPath, 512 * 1024)),
      manifestIdentity: sqliteFileIdentity(manifestPath),
    });
    return manifest;
  } catch (error) {
    if (
      error instanceof SqliteWorkerFailure &&
      error.refusal?.sqliteWorkerFailure === "policy-constraint"
    )
      throw policyConstraintError(
        error.refusal,
        policy,
        generation && !retireRefusedGeneration(generation)
          ? relative(fs.realpathSync(loaded.projectRoot), generation.path)
          : null,
      );
    if (
      error instanceof SqliteWorkerFailure &&
      generation &&
      !["cancelled", "backend-unavailable", "input"].includes(error.kind)
    )
      throw unfinishedAttemptError(
        error,
        relative(fs.realpathSync(loaded.projectRoot), generation.path),
        loaded.config.sqlite?.timeoutSeconds,
      );
    throw error;
  } finally {
    generation?.close();
    owner.close();
  }
};

/** Remove a refused attempt's folder when it holds nothing but its owner record. */
const retireRefusedGeneration = (generation: {
  readonly path: string;
  assertOwned(): void;
}): boolean => {
  try {
    generation.assertOwned();
    const entries = fs.readdirSync(generation.path);
    if (entries.length !== 1 || entries[0] !== "owner.json") return false;
    fs.unlinkSync(join(generation.path, "owner.json"));
    fs.rmdirSync(generation.path);
    return true;
  } catch {
    return false;
  }
};

const constraintAdvice = (
  constraint: string,
  target: string,
  replaced: boolean,
): string => {
  if ((constraint === "UNIQUE" || constraint === "PRIMARY KEY") && replaced)
    return `REPLACE gives every row the same value, so it cannot be used for ${target} when the table has more than one row. Use KEEP if its values are safe to keep; SQLite baselines have no per-row replacement.`;
  if (constraint === "NOT NULL")
    return `Replace ${target} with a non-null value, or KEEP it.`;
  if (constraint === "column type")
    return `Replace ${target} with a value of the column's declared type, or KEEP it.`;
  if (constraint === "CHECK")
    return `Choose replacement values that the CHECK constraints on ${target} accept, or KEEP those columns.`;
  if (constraint === "FOREIGN KEY")
    return `A replaced key in ${target} no longer matches a row in its parent table. KEEP key columns, or replace them with a value that exists in the parent table.`;
  return `Change the policy decision for ${target}.`;
};

/** Name the broken constraint and the policy decisions involved; never row values. */
const policyConstraintError = (
  refusal: Extract<
    SqliteWorkerRefusal,
    { sqliteWorkerFailure: "policy-constraint" }
  >,
  policy: SQLitePrivacyPolicy,
  retainedFolder: string | null,
): RehearsalError => {
  const constraint = SQLITE_CONSTRAINT_NAMES[refusal.errorCode] ?? "constraint";
  const rule = policy.tables.find((table) => table.name === refusal.table);
  const decisions = refusal.columns.map((column) => {
    const decision = rule?.columns.find((entry) => entry.name === column);
    return {
      column,
      action: decision?.action ?? "KEEP",
      value: decision?.action === "REPLACE" ? decision.value : undefined,
    };
  });
  const target = refusal.columns.length
    ? refusal.columns.map((column) => `${refusal.table}.${column}`).join(", ")
    : refusal.table;
  return new RehearsalError({
    category: "configuration_invalid",
    code: "SQLITE_POLICY_CONSTRAINT",
    message: `The SQLite privacy policy cannot be applied: the copied rows break a ${constraint} constraint on ${target}.`,
    expected:
      "every row copied under the privacy policy satisfies the table's constraints",
    actual: decisions.length
      ? decisions
          .map(
            ({ column, action, value }) =>
              `${refusal.table}.${column}: ${action}${action === "REPLACE" ? (value === null ? " with null" : " with one value") : ""}`,
          )
          .join("; ")
      : `a ${constraint} constraint on ${refusal.table}`,
    context: {
      table: refusal.table,
      columns: refusal.columns,
      constraint,
    },
    refused: `No baseline was created and the source database was not changed. ${retainedFolder ? `This attempt's private folder ${retainedFolder} was kept for review.` : "This attempt's private files were removed."}`,
    suggestions: [
      constraintAdvice(
        constraint,
        target,
        decisions.some(({ action }) => action === "REPLACE"),
      ),
      "Update the privacy policy, then create the baseline again. No row values are shown here.",
    ],
  });
};

/** A failed attempt keeps its folder for review; say where it is and what it may hold. */
const unfinishedAttemptError = (
  failure: SqliteWorkerFailure,
  folder: string,
  timeoutSeconds: number | undefined,
): RehearsalError =>
  new RehearsalError({
    category:
      failure.kind === "cleanup-unconfirmed"
        ? "unsafe_environment"
        : failure.kind === "deadline" || failure.kind === "memory-limit"
          ? "runtime_dependency_failure"
          : "internal_failure",
    code: failure.code,
    message:
      failure.kind === "deadline"
        ? `Creating the SQLite baseline took longer than \`sqlite.timeoutSeconds\`${timeoutSeconds ? ` (${timeoutSeconds} s)` : ""}.`
        : failure.kind === "memory-limit"
          ? "The SQLite worker reached its memory limit while creating the baseline."
          : "The SQLite baseline could not be created. SQLite's own message is not shown because it can contain values.",
    refused: `No baseline was created and the source database was not changed. This attempt's private folder ${folder} was kept for review; it can hold a private copy of the source database.`,
    suggestions: [
      ...(failure.kind === "deadline"
        ? [
            "Raise `sqlite.timeoutSeconds` if the source database needs longer to copy, then create the baseline again.",
          ]
        : failure.kind === "memory-limit"
          ? [
              "Check `sqlite.maximumBytes` against the source database's size; the copy runs in a worker with a fixed memory limit.",
            ]
          : []),
      failure.kind === "cleanup-unconfirmed"
        ? `Rehearsal could not confirm that its worker stopped. Check that no Rehearsal command is still running before you delete ${folder}.`
        : `Delete ${folder} when you no longer need it; no rehearsal uses it. \`npx @rehearsal-db/core doctor\` lists unfinished attempts.`,
    ],
  });

/**
 * Before the first baseline, say so and how to create it, as `doctor` does. The CLI
 * rebuilds it from the runtime manager's fixed line, so it takes only the configured path.
 */
export const missingSqliteBaseline = (
  sourceDatabase: string | undefined,
): RehearsalError =>
  new RehearsalError({
    category: "baseline_invalid",
    code: "SQLITE_BASELINE_MISSING",
    message: "No SQLite baseline exists yet.",
    expected: "an active SQLite baseline created from the reviewed source",
    actual: "no baseline has been created for this project",
    refused: "Nothing was read from the source or changed.",
    suggestions: [
      "Review the source, exhaustive SQLite privacy policy and current-file ledger, then create the SQLite baseline.",
      `Create it with \`npx @rehearsal-db/core baseline create --records=${sourceDatabase ?? "<source database>"} --ledger=<ledger file>\`; \`npx @rehearsal-db/core doctor\` checks these inputs first.`,
    ],
  });

export const readSqliteBaseline = (
  loaded: Loaded,
): { manifest: SqliteBaselineManifest; database: string } => {
  const ownerPath = join(loaded.paths.artifactDirectory, "sqlite");
  if (
    !sqlitePathExists(ownerPath) ||
    !sqlitePathExists(join(ownerPath, "active.json"))
  )
    throw missingSqliteBaseline(loaded.config.sqlite?.sourceDatabase);
  const owner = sqliteOwnedDirectory(
    loaded.projectRoot,
    ownerPath,
    loaded.config,
  );
  let generation: ReturnType<typeof sqliteOwnedDirectory> | undefined;
  try {
    const active = readSqliteJson<{
      version: number;
      engine: string;
      generationId: string;
      manifestSha256: string;
      manifestIdentity: SqliteFileIdentity;
    }>(join(owner.path, "active.json"));
    if (
      !active ||
      typeof active !== "object" ||
      active.version !== 1 ||
      active.engine !== "sqlite" ||
      typeof active.generationId !== "string" ||
      !generationPattern.test(active.generationId) ||
      !shaPattern.test(active.manifestSha256)
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "SQLite active baseline reference is invalid.",
      );
    generation = sqliteOwnedDirectory(
      loaded.projectRoot,
      join(owner.path, "generations", active.generationId),
      loaded.config,
    );
    const manifestPath = join(generation.path, "baseline-manifest.json");
    assertSqliteFile(manifestPath, active.manifestIdentity);
    const manifest = readSqliteJson<SqliteBaselineManifest>(manifestPath);
    if (
      !manifest ||
      typeof manifest !== "object" ||
      sqliteSha256(readSqliteBytes(manifestPath, 512 * 1024)) !==
        active.manifestSha256 ||
      manifest.formatVersion !== 6 ||
      manifest.engine?.family !== "sqlite" ||
      manifest.engine.service !== "sqlite" ||
      !isQualifiedSqliteVersion(manifest.engine.version) ||
      manifest.engine.driverVersion !== 1 ||
      manifest.engine.codecVersion !== 1 ||
      manifest.generationId !== active.generationId ||
      !Array.isArray(manifest.history) ||
      manifest.history.length > 1000 ||
      !shaPattern.test(manifest.databaseSha256) ||
      !shaPattern.test(manifest.schemaSha256) ||
      !Number.isSafeInteger(manifest.rowCount) ||
      manifest.rowCount < 0 ||
      manifest.rowCount > 100000 ||
      !Number.isSafeInteger(manifest.tableCount) ||
      manifest.tableCount < 0 ||
      manifest.tableCount > 256 ||
      manifest.historyEvidence !== "owner-declared-current-input-checksums" ||
      manifest.history.some(
        (x) =>
          !x ||
          typeof x.filename !== "string" ||
          !isSqliteMigrationFilename(x.filename) ||
          typeof x.sha256 !== "string" ||
          !shaPattern.test(x.sha256),
      )
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "The SQLite baseline format or checksum is invalid.",
      );
    const database = join(generation.path, "baseline.sqlite");
    assertSqliteFile(database, manifest.databaseIdentity);
    if (
      sqliteSha256(
        readSqliteBytes(database, loaded.config.sqlite!.maximumBytes),
      ) !== manifest.databaseSha256
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "The immutable SQLite baseline database changed.",
      );
    const policy = sqliteProjectPath(
      loaded.projectRoot,
      loaded.paths.sanitizationPolicy,
    );
    if (
      sqliteSha256(readSqliteBytes(policy, 256 * 1024)) !==
      manifest.sanitizationPolicySha256
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "SQLite privacy policy differs from the active baseline.",
      );
    owner.assertOwned();
    generation.assertOwned();
    return { manifest, database };
  } finally {
    generation?.close();
    owner.close();
  }
};

/** Project-relative folders of failed attempts: generations without a manifest that no baseline uses. */
export const unfinishedSqliteAttempts = (loaded: Loaded): string[] => {
  try {
    const owner = join(loaded.paths.artifactDirectory, "sqlite");
    const generations = join(owner, "generations");
    if (!fs.lstatSync(generations).isDirectory()) return [];
    let active: unknown;
    try {
      active = readSqliteJson<{ generationId?: unknown }>(
        join(owner, "active.json"),
      )?.generationId;
    } catch {
      active = undefined;
    }
    const root = fs.realpathSync(loaded.projectRoot);
    const canonical = fs.realpathSync(generations);
    return fs
      .readdirSync(generations)
      .filter(
        (name) =>
          generationPattern.test(name) &&
          name !== active &&
          fs.lstatSync(join(generations, name)).isDirectory() &&
          !sqlitePathExists(join(generations, name, "baseline-manifest.json")),
      )
      .sort()
      .slice(0, 1000)
      .map((name) => relative(root, join(canonical, name)));
  } catch {
    return [];
  }
};

export const sqliteCandidatePlan = (loaded: Loaded) => {
  const baseline = readSqliteBaseline(loaded).manifest;
  const files = readSqliteMigrations(loaded);
  for (let i = 0; i < baseline.history.length; i++)
    if (
      files[i]?.filename !== baseline.history[i]!.filename ||
      files[i]?.sha256 !== baseline.history[i]!.sha256
    )
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "The SQLite baseline migration prefix drifted.",
      );
  const candidates = files.slice(baseline.history.length);
  const candidateSha256 = sqliteSha256(
    JSON.stringify({
      formatVersion: 1,
      family: "sqlite",
      engine: baseline.engine,
      baselineGenerationId: baseline.generationId,
      baselineSha256: baseline.databaseSha256,
      policySha256: baseline.sanitizationPolicySha256,
      configurationSha256: runtimeConfigurationSha256(loaded.config),
      files: files.map(({ filename, sha256 }) => ({ filename, sha256 })),
    }),
  );
  return { baseline, files, candidates, candidateSha256 };
};
