/**
 * golang-migrate migration folders, read the way golang-migrate 4.20.1 reads them
 * (`source/parse.go`, `source/iofs/iofs.go`): `<version>_<name>.up.sql` and
 * `<version>_<name>.down.sql`. Rehearsal runs only the up files. Its PostgreSQL
 * driver (`database/postgres/postgres.go`) sends each file as one query and keeps
 * one row in `schema_migrations`: the version is marked dirty before the file runs
 * and clean after it. Rehearsal writes the same row the same way.
 */
import { fileURLToPath } from "node:url";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
import type { MigrationFileNaming } from "../migration_history.mjs";
import { psqlOneQuery } from "./psql_one_query.mjs";

// golang-migrate's own pattern; the extension is whatever follows the direction.
const TOOL_NAME = /^([0-9]+)_(.*)\.(down|up)\.(.*)$/u;
// Rehearsal's history keeps 14-digit versions, golang-migrate's default
// `migrate create` timestamp.
const VERSION = /^\d{14}$/u;

const refusal = (directory: URL, filename: string, problem: string) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "GOLANG_MIGRATE_MIGRATION_UNREADABLE",
    message: `The golang-migrate folder ${fileURLToPath(directory)} has ${JSON.stringify(filename)}, which ${problem}.`,
    expected:
      "YYYYMMDDHHMMSS_name.up.sql, with an optional YYYYMMDDHHMMSS_name.down.sql",
    actual: filename,
    refused: "No migration SQL was started.",
    suggestions: [
      "Name each migration as `migrate create -ext sql` does, for example 20260101000000_create_widgets.up.sql and 20260101000000_create_widgets.down.sql.",
      "Move SQL files that are not migrations out of the migration folder.",
    ],
  });

export const GOLANG_MIGRATE_NAMING: MigrationFileNaming = Object.freeze({
  lists: (filename: string) =>
    TOOL_NAME.test(filename) || filename.endsWith(".sql"),
  parse: (filename: string, directory: URL) => {
    const match = TOOL_NAME.exec(filename);
    if (!match)
      throw refusal(
        directory,
        filename,
        "golang-migrate would skip because it is not named <version>_<name>.up.sql or .down.sql",
      );
    const [, version, name, direction, extension] = match;
    if (extension !== "sql")
      throw refusal(
        directory,
        filename,
        "golang-migrate would run as a migration, but only .sql files can be rehearsed",
      );
    if (!VERSION.test(version!))
      throw refusal(
        directory,
        filename,
        "has a version that is not 14 digits; Rehearsal reads only timestamp versions so far",
      );
    return direction === "up" ? { version: version!, name: name! } : null;
  },
  // golang-migrate refuses two files for one version and direction, and counts a
  // version that has only a down file; Rehearsal refuses both before reading SQL.
  check: (filenames: readonly string[], directory: URL) => {
    const seen = new Map<string, string>();
    const ups = new Set<string>();
    for (const filename of filenames) {
      const match = TOOL_NAME.exec(filename);
      if (!match) continue;
      const key = `${BigInt(match[1]!)}.${match[3]}`;
      if (seen.has(key))
        throw refusal(
          directory,
          filename,
          `has the same version and direction as ${JSON.stringify(seen.get(key))}`,
        );
      seen.set(key, filename);
      if (match[3] === "up") ups.add(String(BigInt(match[1]!)));
    }
    for (const [key, filename] of seen)
      if (key.endsWith(".down") && !ups.has(key.slice(0, -".down".length)))
        throw refusal(
          directory,
          filename,
          "is a down migration without an up file, which golang-migrate would still count as a version",
        );
  },
});

/** golang-migrate's history table, created in the current schema as it creates it. */
export const GOLANG_MIGRATE_HISTORY_TABLE_SQL =
  "create table if not exists schema_migrations (version bigint not null primary key, dirty boolean not null);";

/** The one row golang-migrate keeps, as `version:dirty`, or empty before any migration. */
export const GOLANG_MIGRATE_HISTORY_SQL =
  "select coalesce(string_agg(version::text || ':' || dirty::text, ','), '') from schema_migrations;";

const setVersion = (version: string, dirty: boolean) =>
  `begin; truncate schema_migrations; insert into schema_migrations (version, dirty) values (${version}, ${dirty}); commit;`;

/**
 * The psql script for one up file: the version marked dirty, the file sent as one
 * query, then the version marked clean. A failure stops psql with the version left
 * dirty, as golang-migrate leaves it. psql reports the failure on the query's line;
 * an error with a position also gets psql's `LINE n:`, counted within the file.
 */
export const golangMigrateUpScript = ({
  text,
  version,
  recordHistory,
}: {
  text: string;
  version: string;
  recordHistory: boolean;
}): string => {
  if (!VERSION.test(version))
    throw new Error("A golang-migrate migration version must be 14 digits.");
  const value = String(BigInt(version));
  return [
    ...(recordHistory ? [setVersion(value, true)] : []),
    psqlOneQuery(text),
    ...(recordHistory ? [setVersion(value, false)] : []),
    "",
  ].join("\n");
};

/** The row golang-migrate would hold after these versions: the last one, clean. */
export const golangMigrateHistoryRow = (versions: readonly string[]) =>
  versions.length === 0 ? "" : `${BigInt(versions.at(-1)!)}:false`;
