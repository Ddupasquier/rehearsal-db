/**
 * How a SQLite project's migration folder names its files, by the configured
 * migration format, and the per-format refusals that come before any database
 * work: Rehearsal refuses what the tool would refuse or run differently.
 */
import { pathToFileURL } from "node:url";
import type { SqliteMigrationFormat } from "../../project/configuration/configuration_migration_format.mjs";
import {
  D1_FILE,
  D1_NAMING,
} from "../../runtime/migrations/formats/d1_format.mjs";
import { assertDbmateMigrations } from "../../runtime/migrations/formats/dbmate_format.mjs";
import {
  DRIZZLE_FILE,
  drizzleSqliteMigrationNames,
} from "../../runtime/migrations/formats/drizzle_sqlite_format.mjs";
import {
  FLYWAY_NAMING,
  assertFlywayPlaceholderFree,
} from "../../runtime/migrations/formats/flyway_format.mjs";
import { prismaSqliteMigrationNames } from "../../runtime/migrations/formats/prisma_sqlite_format.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { sqliteError } from "./sqlite_files.mjs";

// Hyphens and capitals are common in hand-written names; the name stays one path
// segment, with no dots, separators, spaces or control characters.
const PLAIN = /^([0-9]{14})_([A-Za-z0-9_-]+)\.sql$/u;
const FLYWAY = /^V([0-9]{14})__([A-Za-z0-9_-]+)\.sql$/u;

/** A name some SQLite migration format allows; a stored baseline's history is checked with it. */
export const isSqliteMigrationFilename = (filename: string) =>
  PLAIN.test(filename) ||
  FLYWAY.test(filename) ||
  D1_FILE.test(filename) ||
  DRIZZLE_FILE.test(filename);

const unsupportedName = (folder: string, filename: string, flyway: boolean) => {
  const expected = flyway
    ? "VYYYYMMDDHHMMSS__description.sql"
    : "YYYYMMDDHHMMSS_name.sql";
  return new RehearsalError({
    category: "migration_verification_failure",
    code: "MIGRATION_NAME_UNSUPPORTED",
    message: flyway
      ? `The migration folder ${folder} contains ${JSON.stringify(filename)}: a Flyway migration for SQLite is named VYYYYMMDDHHMMSS__description.sql, with only letters, digits, underscores and hyphens in the description.`
      : `The migration folder ${folder} contains ${JSON.stringify(filename)}: a SQLite migration is named YYYYMMDDHHMMSS_name.sql, with only letters, digits, underscores and hyphens in the name.`,
    expected,
    actual: filename,
    refused: "No further Rehearsal action was performed.",
    suggestions: [
      flyway
        ? "Rename the migration, for example to V20260101000000__create_widgets.sql."
        : "Rename the migration, for example to 20260101000000_create_widgets.sql.",
      "Move SQL files that are not migrations out of the migration folder.",
    ],
  });
};

export interface SqliteMigrationName {
  readonly filename: string;
  /** Where the SQL is, relative to the folder, when it isn't `filename`. */
  readonly source?: string;
  readonly version: string;
  readonly name: string;
}

/**
 * The migrations in one folder listing, in order, as the format names them.
 * Plain SQL and dbmate files are `YYYYMMDDHHMMSS_name.sql`; every other `.sql`
 * file is refused. Flyway files are `VYYYYMMDDHHMMSS__description.sql`, and the
 * files Flyway would read differently (subfolders, repeatable, undo, baseline
 * and script migrations, callbacks, per-script settings) are refused by name.
 */
export const sqliteMigrationNames = (
  folder: string,
  entries: readonly { readonly name: string; readonly directory: boolean }[],
  format: SqliteMigrationFormat | undefined,
  /**
   * Drizzle's `meta/_journal.json`, or Prisma's `migration_lock.toml`, for those
   * formats; null when the folder has none.
   */
  formatFile: Buffer | null = null,
): readonly SqliteMigrationName[] => {
  const names =
    format?.kind === "prisma"
      ? prismaSqliteMigrationNames(
          pathToFileURL(`${folder}/`),
          entries,
          formatFile,
        )
      : format?.kind === "drizzle"
        ? // The journal, not the file names, gives Drizzle's order; meta/ holds it.
          drizzleSqliteMigrationNames(
            pathToFileURL(`${folder}/`),
            entries.filter((entry) => !entry.directory).map(({ name }) => name),
            formatFile,
          )
        : namesInFolder(folder, entries, format);
  const versions = new Set<string>();
  for (const { version } of names) {
    if (versions.has(version))
      throw sqliteError(
        "SQLITE_INPUT_INVALID",
        "SQLite migration versions must be unique.",
      );
    versions.add(version);
  }
  return names;
};

const namesInFolder = (
  folder: string,
  entries: readonly { readonly name: string; readonly directory: boolean }[],
  format: SqliteMigrationFormat | undefined,
): readonly SqliteMigrationName[] => {
  if (format?.kind === "flyway") {
    const url = pathToFileURL(`${folder}/`);
    for (const name of entries
      .filter((entry) => entry.directory)
      .map((entry) => entry.name)
      .sort())
      FLYWAY_NAMING.subfolder!(name, url);
    const listed = entries
      .filter((entry) => FLYWAY_NAMING.lists(entry.name))
      .map((entry) => entry.name)
      .sort();
    FLYWAY_NAMING.check!(listed, url);
    return listed.flatMap((filename) => {
      // A script Flyway never runs is skipped, as Flyway skips it.
      if (FLYWAY_NAMING.parse(filename, url) === null) return [];
      const match = FLYWAY.exec(filename);
      if (!match) throw unsupportedName(folder, filename, true);
      return [{ filename, version: match[1]!, name: match[2]! }];
    });
  }
  if (format?.kind === "d1") {
    // wrangler's default pattern reads only the top of the folder: subfolders are
    // not migrations, as wrangler skips them.
    const url = pathToFileURL(`${folder}/`);
    const listed = entries
      .filter((entry) => !entry.directory && D1_NAMING.lists(entry.name))
      .map((entry) => entry.name)
      .sort();
    D1_NAMING.check!(listed, url);
    return listed.map((filename) => ({
      filename,
      ...D1_NAMING.parse(filename, url)!,
    }));
  }
  // Only .sql files are migrations, as for PostgreSQL: a Finder .DS_Store or a
  // README beside them is not part of the history.
  const listed = entries
    .map((entry) => entry.name)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const misnamed = listed.find((name) => !PLAIN.test(name));
  if (misnamed !== undefined) throw unsupportedName(folder, misnamed, false);
  return listed.map((filename) => {
    const match = PLAIN.exec(filename)!;
    return { filename, version: match[1]!, name: match[2]! };
  });
};

/** Refuse, by file and line, a migration the format's tool would run differently. */
export const assertSqliteFormatMigrations = (
  format: SqliteMigrationFormat | undefined,
  files: readonly { readonly filename: string; readonly sql: string }[],
) => {
  const texts = files.map(({ filename, sql }) => ({ filename, text: sql }));
  if (format?.kind === "dbmate") assertDbmateMigrations(texts);
  if (format?.kind === "flyway") assertFlywayPlaceholderFree(texts);
};
