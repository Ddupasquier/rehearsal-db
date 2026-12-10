/**
 * `baseline draft` for SQLite: the migration ledger through a named migration, a
 * synthetic records database built from those migrations, and, when the project has
 * none, a privacy policy for those records. It never opens an existing database.
 */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import { getOperationCancellationSignal } from "../../shared/cancellation.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import {
  parseSqliteJson,
  readSqliteBytes,
  sqlitePathExists,
  sqliteProjectPath,
  writeSqliteJson,
} from "../../targets/sqlite/sqlite_files.mjs";
import type {
  SQLitePrivacyPolicy,
  SqliteDraftTable,
} from "../../targets/sqlite/sqlite_worker_contract.mjs";
import { runSqliteWorkerJob } from "../../targets/sqlite/sqlite_worker_process.mjs";
import {
  SQLITE_DRAFT_RECORDS,
  readSqliteMigrations,
  type SqliteHistoryEntry,
  type SqliteMigrationEntry,
} from "./sqlite_baseline.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

export { SQLITE_DRAFT_RECORDS };
export const SQLITE_DRAFT_LEDGER = "rehearsal/sqlite-ledger.json";

export type SqliteDraftFileAction = "create" | "unchanged" | "exists";
export interface SqliteDraftPolicyReview {
  readonly path: string;
  /** `create`: no policy exists, so the draft proposes every column KEEP. */
  readonly action: "create" | "unchanged";
  /** Drafted columns the existing policy does not list, as `table.column`. */
  readonly missing: readonly string[];
  /** Policy entries the drafted schema does not have, as `table` or `table.column`. */
  readonly extra: readonly string[];
  readonly readable: boolean;
}
export interface SqliteDraftResult {
  readonly mode: "preview" | "written";
  readonly target: "sqlite";
  readonly through: string;
  readonly ledger: readonly SqliteHistoryEntry[];
  /** Migrations after `through`; they become rehearsal candidates. */
  readonly laterMigrations: readonly string[];
  readonly records: {
    readonly path: string;
    readonly action: SqliteDraftFileAction;
  };
  readonly ledgerFile: {
    readonly path: string;
    readonly action: SqliteDraftFileAction;
  };
  readonly policy: SqliteDraftPolicyReview;
  readonly tables: readonly SqliteDraftTable[];
  readonly rowCount: number;
  readonly nextCommand: string;
}

const LIST_LIMIT = 20;
const DRAFT_DATABASE = "draft.sqlite";
const draftFiles =
  /^(?:draft\.sqlite|\.sqlite-draft-[0-9a-f-]{36})(?:-wal|-shm|-journal)?$/u;

const draftError = (
  code: string,
  message: string,
  suggestions: readonly string[],
  refused = "Rehearsal did not write a file.",
) =>
  new RehearsalError({
    category: "configuration_invalid",
    code,
    message,
    refused,
    suggestions: [...suggestions],
  });

/** Accept a migration file name, a path ending in it, or its 14-digit version. */
const resolveThrough = (
  files: readonly SqliteMigrationEntry[],
  through: string,
  migrationDirectory: string,
): number => {
  const name = basename(through.trim().replaceAll("\\", "/"));
  const index = files.findIndex(
    (file) =>
      file.filename === name ||
      file.filename === `${name}.sql` ||
      file.version === name,
  );
  if (index >= 0) return index;
  const known = files.length
    ? `Migrations run from ${files[0]!.filename} to ${files.at(-1)!.filename}.`
    : `${migrationDirectory} has no timestamp_name.sql migrations yet.`;
  throw draftError(
    "BASELINE_DRAFT_MIGRATION_UNKNOWN",
    `No migration in ${migrationDirectory} matches --through=${through}.`,
    [
      known,
      "Pass the last migration your baseline should already include, as its file name or 14-digit version.",
    ],
    "Rehearsal did not run a migration or write a file.",
  );
};

const reviewPolicy = (
  loaded: Loaded,
  tables: readonly SqliteDraftTable[],
): SqliteDraftPolicyReview => {
  const path = relative(loaded.projectRoot, loaded.paths.sanitizationPolicy);
  const absolute = sqliteProjectPath(
    loaded.projectRoot,
    loaded.paths.sanitizationPolicy,
    true,
  );
  if (!sqlitePathExists(absolute))
    return { path, action: "create", missing: [], extra: [], readable: true };
  let policy: SQLitePrivacyPolicy | undefined;
  try {
    policy = parseSqliteJson<SQLitePrivacyPolicy>(
      readSqliteBytes(absolute, 256 * 1024),
    );
  } catch {
    policy = undefined;
  }
  if (!policy || !Array.isArray(policy.tables))
    return {
      path,
      action: "unchanged",
      missing: [],
      extra: [],
      readable: false,
    };
  const declared = new Map(
    policy.tables
      .filter((table) => table && typeof table.name === "string")
      .map((table) => [
        table.name,
        new Set(
          (Array.isArray(table.columns)
            ? (table.columns as readonly { name?: unknown }[])
            : []
          ).map((column) => column?.name),
        ),
      ]),
  );
  const missing: string[] = [];
  const extra: string[] = [];
  const drafted = new Map(
    tables.map((table) => [table.name, new Set(table.columns)]),
  );
  for (const table of tables)
    for (const column of table.columns)
      if (!declared.get(table.name)?.has(column))
        missing.push(`${table.name}.${column}`);
  for (const [table, columns] of declared) {
    const draftedColumns = drafted.get(table);
    if (!draftedColumns) extra.push(table);
    else
      for (const column of columns)
        if (typeof column === "string" && !draftedColumns.has(column))
          extra.push(`${table}.${column}`);
  }
  return {
    path,
    action: "unchanged",
    missing: missing.slice(0, LIST_LIMIT),
    extra: extra.slice(0, LIST_LIMIT),
    readable: true,
  };
};

/** Every column KEEP: each value in the drafted records is synthetic. */
const keepPolicy = (
  tables: readonly SqliteDraftTable[],
): SQLitePrivacyPolicy => ({
  policyVersion: 1,
  engine: "sqlite",
  tables: tables.map((table) => ({
    name: table.name,
    columns: table.columns.map((name) => ({ name, action: "KEEP" as const })),
  })),
});

const ledgerJson = (ledger: readonly SqliteHistoryEntry[]) =>
  `${JSON.stringify(ledger, null, 2)}\n`;

/** Remove the private draft folder: only files this module and the worker create there. */
const removeDraftDirectory = (path: string) => {
  try {
    for (const name of fs.readdirSync(path))
      if (draftFiles.test(name)) fs.unlinkSync(join(path, name));
    fs.rmdirSync(path);
  } catch {
    // An unexpected entry keeps the folder for review; it holds only synthetic data.
  }
};

/** Move the worker's database into place without replacing an existing file. */
const placeRecords = (projectRoot: string, from: string, to: string) => {
  fs.mkdirSync(dirname(to), { recursive: true });
  // The folder must still be a plain project folder, not a link elsewhere.
  sqliteProjectPath(projectRoot, dirname(to));
  try {
    fs.linkSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  fs.unlinkSync(from);
};

export const draftSqliteBaseline = async (
  loaded: Loaded,
  { through, write }: { through: string; write: boolean },
): Promise<SqliteDraftResult> => {
  if (!loaded.config.sqlite || loaded.config.runtime.target !== "sqlite")
    throw draftError(
      "BASELINE_DRAFT_TARGET_UNSUPPORTED",
      "baseline draft supports SQLite projects so far.",
      [
        "For PostgreSQL and Supabase, prepare NDJSON records and a migration ledger as described in https://ddupasquier.github.io/rehearsal-db/getting-started/, then run rehearsal baseline prepare.",
      ],
      "Rehearsal did not run a migration or write a file.",
    );
  const migrationDirectory = relative(
    loaded.projectRoot,
    loaded.paths.migrationDirectory,
  );
  const files = readSqliteMigrations(loaded);
  const index = resolveThrough(files, through, migrationDirectory);
  const included = files.slice(0, index + 1);
  const ledger = included.map(({ filename, sha256 }) => ({ filename, sha256 }));
  const recordsPath = resolve(loaded.projectRoot, SQLITE_DRAFT_RECORDS);
  const ledgerPath = resolve(loaded.projectRoot, SQLITE_DRAFT_LEDGER);
  sqliteProjectPath(loaded.projectRoot, recordsPath, true);
  sqliteProjectPath(loaded.projectRoot, ledgerPath, true);
  const recordsAction: SqliteDraftFileAction = sqlitePathExists(recordsPath)
    ? "exists"
    : "create";
  const ledgerAction: SqliteDraftFileAction = !sqlitePathExists(ledgerPath)
    ? "create"
    : readSqliteBytes(ledgerPath, 512 * 1024).toString("utf8") ===
        ledgerJson(ledger)
      ? "unchanged"
      : "exists";
  if (write)
    for (const [action, path] of [
      [recordsAction, SQLITE_DRAFT_RECORDS],
      [ledgerAction, SQLITE_DRAFT_LEDGER],
    ] as const)
      if (action === "exists")
        throw draftError(
          "BASELINE_DRAFT_FILE_EXISTS",
          `${path} already exists, and Rehearsal never overwrites it.`,
          [
            `Review ${path}; delete or rename it if you want a new draft, then rerun with --write.`,
          ],
        );

  // The worker builds the database in a private temporary folder, so a preview
  // leaves the project untouched. mkdtemp creates it owner-only (0700); the worker
  // needs its canonical path, and macOS temporary folders sit behind a symlink.
  let directory: string | undefined;
  try {
    directory = fs.realpathSync(
      fs.mkdtempSync(join(tmpdir(), "rehearsal-draft-")),
    );
    fs.chmodSync(directory, 0o700);
    const database = join(directory, DRAFT_DATABASE);
    const result = await runSqliteWorkerJob(
      {
        operation: "draft",
        destinationDatabase: database,
        migrations: included.map(({ filename, sql, sha256 }) => ({
          filename,
          sql,
          sha256,
        })),
        maximumBytes: loaded.config.sqlite.maximumBytes,
      },
      {
        timeoutMs: loaded.config.sqlite.timeoutSeconds * 1000,
        ...(getOperationCancellationSignal()
          ? { signal: getOperationCancellationSignal()! }
          : {}),
      },
    );
    const tables = result.draft?.tables ?? [];
    const policy = reviewPolicy(loaded, tables);
    if (write) {
      // Each file is created exclusively; a later failure removes this run's files.
      const created: string[] = [];
      try {
        if (ledgerAction === "create") {
          fs.mkdirSync(dirname(ledgerPath), { recursive: true });
          writeSqliteJson(ledgerPath, ledger, true);
          created.push(ledgerPath);
        }
        if (policy.action === "create") {
          const policyPath = sqliteProjectPath(
            loaded.projectRoot,
            loaded.paths.sanitizationPolicy,
            true,
          );
          fs.mkdirSync(dirname(policyPath), { recursive: true });
          writeSqliteJson(policyPath, keepPolicy(tables), true);
          created.push(policyPath);
        }
        placeRecords(loaded.projectRoot, database, recordsPath);
      } catch (error) {
        for (const path of created.reverse()) fs.rmSync(path, { force: true });
        throw error;
      }
    }
    return {
      mode: write ? "written" : "preview",
      target: "sqlite",
      through: included.at(-1)!.filename,
      ledger,
      laterMigrations: files
        .slice(index + 1)
        .map((file) => file.filename)
        .slice(0, LIST_LIMIT),
      records: { path: SQLITE_DRAFT_RECORDS, action: recordsAction },
      ledgerFile: { path: SQLITE_DRAFT_LEDGER, action: ledgerAction },
      policy,
      tables,
      rowCount: result.rowCount,
      nextCommand: `rehearsal baseline create --records=${SQLITE_DRAFT_RECORDS} --ledger=${SQLITE_DRAFT_LEDGER}`,
    };
  } finally {
    if (directory) removeDraftDirectory(directory);
  }
};
