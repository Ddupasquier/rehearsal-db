/**
 * Purpose: Build and compare content-addressed application migration histories for
 * Rehearsal without trusting timestamp-only migration alignment. Do not run directly;
 * this module is reusable script infrastructure.
 */

import { createHash } from "node:crypto";
import { opendir, readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { RehearsalError } from "../../shared/diagnostics.mjs";

const migrationNamePattern = /^(\d{14})_(.+)\.sql$/u;

// Name the folder as a readable path; a file URL percent-encodes spaces and accents.
const unreadableMigrationName = (directory: URL, filename: string) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "MIGRATION_NAME_UNSUPPORTED",
    message: `The migration folder ${fileURLToPath(directory)} contains ${JSON.stringify(filename)}, which is not named YYYYMMDDHHMMSS_name.sql.`,
    expected: "YYYYMMDDHHMMSS_name.sql",
    actual: filename,
    refused: "No further Rehearsal action was performed.",
    suggestions: [
      "Name each SQL migration with its 14-digit version and a name, for example 20260101000000_create_widgets.sql.",
      "Move SQL files that are not migrations out of the migration folder.",
    ],
  });

export interface MigrationHistoryEntry {
  version: string;
  name: string;
}

export interface MigrationFileEntry extends MigrationHistoryEntry {
  filename: string;
  fileSha256: string;
  /**
   * Where the SQL is, relative to the migration folder, when it isn't `filename`:
   * Prisma keeps each migration in `<folder>/migration.sql`.
   */
  source?: string;
}

/** What a naming reads from one listed entry: its history entry and, for a tool that keeps SQL elsewhere, Rehearsal's name for it and where it is. */
export interface MigrationNamingEntry extends MigrationHistoryEntry {
  readonly filename?: string;
  readonly source?: string;
}

export interface MigrationSourceEntry extends MigrationFileEntry {
  content: string;
}

export interface MigrationLedgerEntry extends MigrationHistoryEntry {
  statementCount: number;
  statementSha256: string;
}

export interface MigrationReplayEntry
  extends MigrationFileEntry, MigrationLedgerEntry {}

export interface MigrationReplayReceipt {
  entries: MigrationReplayEntry[];
  historySha256: string;
}

const sha256 = (value: string | NodeJS.ArrayBufferView): string =>
  createHash("sha256").update(value).digest("hex");

const canonicalJson = (value: unknown): string =>
  `${JSON.stringify(value, null, "\t")}\n`;

const normalizeStatement = (statement: unknown): string => {
  if (typeof statement !== "string") {
    throw new Error("A Rehearsal migration ledger statement is not text.");
  }
  return statement.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
};

const assertOrderedUniqueHistory = <Entry extends MigrationHistoryEntry>(
  entries: readonly Entry[],
  label: string,
): readonly Entry[] => {
  const seen = new Set<string>();
  let previous: string | null = null;
  for (const entry of entries) {
    if (!/^\d{14}$/u.test(entry.version)) {
      throw new Error(
        `${label} has an invalid migration version: ${entry.version}`,
      );
    }
    if (seen.has(entry.version)) {
      throw new Error(
        `${label} contains duplicate migration ${entry.version}.`,
      );
    }
    if (previous !== null && entry.version <= previous) {
      throw new Error(
        `${label} is not in strictly increasing migration order at ${entry.version}.`,
      );
    }
    seen.add(entry.version);
    previous = entry.version;
  }
  return entries;
};

/**
 * Which files of a migration folder hold its history, and their versions. Plain SQL
 * reads every `.sql` file; a tool format may skip files its tool never runs.
 */
export interface MigrationFileNaming {
  /** Directory entries this naming looks at; every other entry is ignored. */
  readonly lists: (filename: string) => boolean;
  /** A listed file's version and name, or null for one the tool never runs. Throws a refusal. */
  readonly parse: (
    filename: string,
    directory: URL,
  ) => MigrationNamingEntry | null;
  /** Checks across every listed file, before any is read. */
  readonly check?: (filenames: readonly string[], directory: URL) => void;
  /** Called for a subfolder, for a tool that also reads migrations in subfolders. Throws a refusal. */
  readonly subfolder?: (name: string, directory: URL) => void;
}

export const PLAIN_SQL_MIGRATION_NAMING: MigrationFileNaming = Object.freeze({
  lists: (filename: string) => filename.endsWith(".sql"),
  parse: (filename: string, directory: URL) => {
    const match = migrationNamePattern.exec(filename);
    if (!match) throw unreadableMigrationName(directory, filename);
    return { version: match[1]!, name: match[2]! };
  },
});

export const readMigrationFileInventory = async (
  directory: URL,
  options: {
    readonly maximumFiles?: number;
    readonly maximumDirectoryEntries?: number;
    readonly readBytes?: (path: URL, filename: string) => Promise<Buffer>;
    readonly naming?: MigrationFileNaming;
  } = {},
): Promise<MigrationFileEntry[]> => {
  const naming = options.naming ?? PLAIN_SQL_MIGRATION_NAMING;
  let names: string[] = [];
  const subfolders: string[] = [];
  if (options.maximumDirectoryEntries === undefined) {
    const entries = await readdir(directory, { withFileTypes: true });
    names = entries.map((entry) => entry.name).filter(naming.lists);
    for (const entry of entries)
      if (entry.isDirectory()) subfolders.push(entry.name);
  } else {
    let visited = 0;
    // Async directory iteration closes its descriptor on success and refusal.
    // Bounded callers must not allocate an arbitrary directory listing first.
    for await (const entry of await opendir(directory)) {
      if (++visited > options.maximumDirectoryEntries)
        throw new Error(
          "Migration inspection exceeds its bounded directory inventory.",
        );
      if (naming.lists(entry.name)) names.push(entry.name);
      if (entry.isDirectory()) subfolders.push(entry.name);
    }
  }
  if (naming.subfolder)
    for (const name of subfolders.sort()) naming.subfolder(name, directory);
  names.sort();
  if (options.maximumFiles !== undefined && names.length > options.maximumFiles)
    throw new Error("Migration inspection exceeds its bounded file inventory.");
  naming.check?.(names, directory);
  const entries: MigrationFileEntry[] = [];
  for (const filename of names) {
    const match = naming.parse(filename, directory);
    if (!match) continue;
    const source = match.source ?? filename;
    const path = new URL(source, directory);
    const bytes = options.readBytes
      ? await options.readBytes(path, source)
      : await readFile(path);
    entries.push({
      version: match.version,
      name: match.name,
      filename: match.filename ?? filename,
      fileSha256: sha256(bytes),
      ...(match.source === undefined ? {} : { source: match.source }),
    });
  }
  return [...assertOrderedUniqueHistory(entries, "Migration files")];
};

export const readMigrationSourceBundle = async ({
  directory,
  sourceLedger,
  naming,
  readInventory,
}: {
  directory: URL;
  sourceLedger: readonly MigrationLedgerEntry[];
  naming?: MigrationFileNaming;
  /** A target's own folder reader, for formats a file naming can't express. */
  readInventory?: (directory: URL) => Promise<MigrationFileEntry[]>;
}): Promise<MigrationSourceEntry[]> => {
  assertOrderedUniqueHistory(sourceLedger, "Source migration ledger");
  const inventory = readInventory
    ? await readInventory(directory)
    : await readMigrationFileInventory(directory, naming ? { naming } : {});
  if (sourceLedger.length > inventory.length) {
    throw new Error(
      "The source migration history contains a version absent from local migration source.",
    );
  }
  const bundle: MigrationSourceEntry[] = [];
  for (let index = 0; index < sourceLedger.length; index += 1) {
    const source = sourceLedger[index]!;
    const file = inventory[index]!;
    if (source.version !== file.version || source.name !== file.name) {
      throw new Error(
        `Source migration ${source.version}_${source.name} does not match local file ${file.filename}.`,
      );
    }
    bundle.push({
      ...file,
      content: await readFile(
        new URL(file.source ?? file.filename, directory),
        "utf8",
      ),
    });
  }
  return bundle;
};

const LEDGER_ROW_FORMAT =
  'Each row is {"version": "YYYYMMDDHHMMSS", "name": "<migration name>", "statements": ["<applied SQL>", …]}.';

/** Name the row (1-based) and the field, never statement text. */
const invalidLedgerRow = (
  label: string,
  index: number,
  row: unknown,
): string | undefined => {
  const at = `${label} row ${index + 1}`;
  if (!row || typeof row !== "object" || Array.isArray(row))
    return `${at} is not a JSON object. ${LEDGER_ROW_FORMAT}`;
  if ("filename" in row && "sha256" in row && !("statements" in row))
    return `${at} has "filename" and "sha256" like a SQLite ledger, but this ledger lists the applied SQL. ${LEDGER_ROW_FORMAT}`;
  const version = "version" in row ? row.version : undefined;
  if (
    (typeof version !== "string" && typeof version !== "number") ||
    !/^\d{14}$/u.test(String(version))
  )
    return `${at} needs "version" as 14 digits (YYYYMMDDHHMMSS). ${LEDGER_ROW_FORMAT}`;
  if (!("name" in row) || typeof row.name !== "string")
    return `${at} (migration ${String(version)}) needs "name" as text. ${LEDGER_ROW_FORMAT}`;
  if (
    !("statements" in row) ||
    !Array.isArray(row.statements) ||
    row.statements.length === 0
  )
    return `${at} (migration ${String(version)}) has no applied statements; "statements" must list the SQL that was applied, in order.`;
  const statement = row.statements.findIndex(
    (value: unknown) => typeof value !== "string",
  );
  if (statement !== -1)
    return `${at} (migration ${String(version)}) statement ${statement + 1} is not text.`;
  return undefined;
};

export const buildMigrationLedgerInventory = (
  rows: unknown,
  label = "Migration ledger",
): MigrationLedgerEntry[] => {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(
      `${label} is empty or unavailable; it must be a non-empty JSON array in migration order. ${LEDGER_ROW_FORMAT}`,
    );
  }
  const entries = rows.map((row: unknown, index) => {
    const problem = invalidLedgerRow(label, index, row);
    if (problem) throw new Error(problem);
    const valid = row as {
      readonly version: string | number;
      readonly name: string;
      readonly statements: readonly unknown[];
    };
    const statements = valid.statements.map(normalizeStatement);
    return {
      version: String(valid.version),
      name: valid.name,
      statementCount: statements.length,
      statementSha256: sha256(JSON.stringify(statements)),
    };
  });
  return [...assertOrderedUniqueHistory(entries, label)];
};

export const createMigrationReplayReceipt = ({
  files,
  ledger,
}: {
  files: readonly MigrationFileEntry[];
  ledger: readonly MigrationLedgerEntry[];
}): MigrationReplayReceipt => {
  assertOrderedUniqueHistory(files, "Migration files");
  assertOrderedUniqueHistory(ledger, "Replayed migration ledger");
  if (files.length !== ledger.length) {
    throw new Error(
      `Migration replay length mismatch: ${files.length} files but ${ledger.length} applied ledger rows.`,
    );
  }
  const entries = files.map((file, index) => {
    const applied = ledger[index]!;
    if (file.version !== applied.version || file.name !== applied.name) {
      throw new Error(
        `Migration replay mismatch at ${file.filename}: ledger contains ${applied.version}_${applied.name}.`,
      );
    }
    return {
      version: file.version,
      name: file.name,
      filename: file.filename,
      fileSha256: file.fileSha256,
      statementCount: applied.statementCount,
      statementSha256: applied.statementSha256,
    };
  });
  return {
    entries,
    historySha256: sha256(canonicalJson(entries)),
  };
};

export const compareSourceToReplay = ({
  sourceLedger,
  replayReceipt,
  snapshotSchemaSha256,
}: {
  sourceLedger: readonly MigrationLedgerEntry[];
  replayReceipt: MigrationReplayReceipt;
  snapshotSchemaSha256?: string;
}) => {
  assertOrderedUniqueHistory(sourceLedger, "Source migration ledger");
  if (!replayReceipt?.entries?.length || !replayReceipt.historySha256) {
    throw new Error("The migration replay receipt is missing or invalid.");
  }
  if (sourceLedger.length > replayReceipt.entries.length) {
    throw new Error(
      "The source migration history contains a version absent from the reviewed replay.",
    );
  }
  const snapshotBacked = snapshotSchemaSha256 !== undefined;
  if (snapshotBacked && !/^[a-f0-9]{64}$/u.test(snapshotSchemaSha256)) {
    throw new Error("The production schema snapshot receipt is invalid.");
  }
  let historicalStatementDifferences = 0;
  for (let index = 0; index < sourceLedger.length; index += 1) {
    const source = sourceLedger[index]!;
    const replayed = replayReceipt.entries[index]!;
    if (source.version !== replayed.version || source.name !== replayed.name) {
      throw new Error(
        `Source migration history is not an exact replay prefix at ${source.version}_${source.name}.`,
      );
    }
    if (
      source.statementCount !== replayed.statementCount ||
      source.statementSha256 !== replayed.statementSha256
    ) {
      if (!snapshotBacked) {
        throw new Error(
          `Applied statement content differs for migration ${source.version}_${source.name}.`,
        );
      }
      historicalStatementDifferences += 1;
    }
  }
  const candidates = replayReceipt.entries.slice(sourceLedger.length);
  return {
    cutoff: sourceLedger.at(-1)!.version,
    candidates,
    candidateSha256: sha256(canonicalJson(candidates)),
    historicalStatementDifferences,
    snapshotSchemaSha256: snapshotBacked ? snapshotSchemaSha256 : null,
  };
};

export const assertNoCrossDatabaseMigrationVersions = ({
  applicationFiles,
  apiFiles,
}: {
  applicationFiles: readonly MigrationHistoryEntry[];
  apiFiles: readonly MigrationHistoryEntry[];
}): void => {
  const applicationVersions = new Set(
    applicationFiles.map((entry) => entry.version),
  );
  const collisions = apiFiles
    .map((entry) => entry.version)
    .filter((version) => applicationVersions.has(version));
  if (collisions.length) {
    throw new Error(
      `Primary and secondary database migration versions collide: ${collisions.join(", ")}.`,
    );
  }
};
