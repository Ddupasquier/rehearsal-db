/**
 * Sense whether a project keeps dbmate, golang-migrate or Flyway migrations. Rehearsal
 * applies these formats' SQL itself, so no tool or package is looked for: only file
 * names, and dbmate's `-- migrate:up` marker in the first bytes of a few files. No
 * project code, tool configuration or environment file is read, and no link is
 * followed.
 */

import { constants } from "node:fs";
import { open, opendir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  DrizzleSqliteDriver,
  MigrationFormat,
} from "../configuration/configuration_migration_format.mjs";
import { readMigrationFileInventory } from "../../runtime/migrations/migration_history.mjs";
import { migrationFileNaming } from "../../runtime/migrations/formats/migration_file_naming.mjs";
import { sqliteMigrationNames } from "../../targets/sqlite/sqlite_migration_names.mjs";
import { metadataKind } from "./project_discovery_metadata.mjs";

export interface DetectedMigrationFormat {
  /**
   * A PostgreSQL format, or `d1`, `drizzle` or `prisma`, which setup finds from a
   * wrangler configuration or a SQLite Drizzle or Prisma configuration.
   */
  readonly kind: MigrationFormat["kind"] | "d1" | "drizzle" | "prisma";
  /** Plain name for people. */
  readonly name:
    | "dbmate"
    | "golang-migrate"
    | "Flyway"
    | "Cloudflare D1"
    | "Drizzle"
    | "Prisma";
  readonly migrationDirectory: string;
  /** Project-relative files that pointed at this format, at most three. */
  readonly evidence: readonly string[];
  /**
   * Why Rehearsal would refuse the folder's file names, as a rehearsal says it;
   * null when they read cleanly. File contents are checked by doctor and each run.
   */
  readonly problem: string | null;
  /**
   * The same for a SQLite project, whose baseline keeps stricter names; absent for
   * golang-migrate, which Rehearsal reads for PostgreSQL only.
   */
  readonly sqliteProblem?: string | null;
  /**
   * A choice setup made for a SQLite project that the owner should confirm, kept
   * as a CHECK note.
   */
  readonly sqliteNote?: string;
  /**
   * The driver that applies a SQLite Drizzle project's migrations, when setup
   * found it is not the libsql default.
   */
  readonly sqliteDriver?: DrizzleSqliteDriver;
}

/** The formats a SQLite rehearsal reads; golang-migrate has no SQLite driver. */
export const isSqliteMigrationFormat = (
  format: DetectedMigrationFormat,
): format is DetectedMigrationFormat & {
  kind: "dbmate" | "flyway" | "d1" | "drizzle" | "prisma";
} =>
  format.kind === "dbmate" ||
  format.kind === "flyway" ||
  format.kind === "d1" ||
  format.kind === "drizzle" ||
  format.kind === "prisma";

// Where each tool keeps migrations by default, and where projects usually move them:
// dbmate `db/migrations`; golang-migrate has no default; Flyway `db/migration`, the
// Java resources folder and the CLI's `sql`.
const FOLDERS = [
  "db/migrations",
  "database/migrations",
  "migrations",
  "db/migration",
  "src/main/resources/db/migration",
  "sql",
];
const MAXIMUM_FOLDER_ENTRIES = 500;
const MAXIMUM_SNIFFED_FILES = 20;
const SNIFF_BYTES = 64 * 1024;
const NAMES = {
  dbmate: "dbmate",
  "golang-migrate": "golang-migrate",
  flyway: "Flyway",
} as const;
// Names each tool gives its files, versions of any length included.
const GOLANG_MIGRATE_FILE = /^\d+_.*\.(up|down)\.sql$/u;
const FLYWAY_FILE = /^([VU]\d[\d._]*__.*|R__.*)\.sql$/u;
const NUMBERED_SQL_FILE = /^\d+_.*\.sql$/u;
// dbmate's directive at the start of a line.
const DBMATE_MARKER = /(?:^|\n)--[\t\f\r ]*migrate:up/u;

/** The first bytes of a regular file, without following a final link. */
const readHead = async (path: string): Promise<string | null> => {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return null;
  }
  try {
    if (!(await handle.stat()).isFile()) return null;
    const bytes = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
};

/** Up to MAXIMUM_FOLDER_ENTRIES file names, or null for a folder too big to sense. */
const fileNames = async (directory: string): Promise<string[] | null> => {
  const names: string[] = [];
  let visited = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (++visited > MAXIMUM_FOLDER_ENTRIES) return null;
      if (entry.isFile()) names.push(entry.name);
    }
  } catch {
    return null;
  }
  return names.sort();
};

/** A real folder, reached without following a link at any level. */
const isRealFolder = async (root: string, folder: string) => {
  const parts = folder.split("/");
  for (let index = 1; index <= parts.length; index++)
    if (
      (await metadataKind(root, parts.slice(0, index).join("/"))) !==
      "directory"
    )
      return false;
  return true;
};

/** The refusal a rehearsal would give for these file names, without reading them. */
const namingProblem = async (
  kind: MigrationFormat["kind"],
  directory: string,
  folder: string,
): Promise<string | null> => {
  const url = pathToFileURL(`${directory}/`);
  try {
    await readMigrationFileInventory(url, {
      naming: migrationFileNaming({ kind }),
      maximumDirectoryEntries: MAXIMUM_FOLDER_ENTRIES,
      // Names, versions and order only: no file is read.
      readBytes: async () => Buffer.alloc(0),
    });
    return null;
  } catch (error) {
    // The config this lands in is committed: name the folder within the project.
    return (error instanceof Error ? error.message : String(error)).replaceAll(
      fileURLToPath(url),
      `${folder}/`,
    );
  }
};

/** The refusal a SQLite rehearsal would give for these file names, without reading them. */
const sqliteNamingProblem = async (
  kind: "dbmate" | "flyway",
  directory: string,
  folder: string,
): Promise<string | null> => {
  const entries: { name: string; directory: boolean }[] = [];
  let visited = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (++visited > MAXIMUM_FOLDER_ENTRIES) return null;
      entries.push({ name: entry.name, directory: entry.isDirectory() });
    }
    sqliteMigrationNames(directory, entries, { kind });
    return null;
  } catch (error) {
    // The config this lands in is committed: name the folder within the project.
    return (error instanceof Error ? error.message : String(error))
      .replaceAll(`${directory}/`, `${folder}/`)
      .replaceAll(directory, folder);
  }
};

const formatsIn = async (
  root: string,
  folder: string,
): Promise<DetectedMigrationFormat[]> => {
  if (!(await isRealFolder(root, folder))) return [];
  const directory = join(root, folder);
  const names = await fileNames(directory);
  if (names === null) return [];
  const found = new Map<MigrationFormat["kind"], string[]>();
  const flyway = names.filter((name) => FLYWAY_FILE.test(name));
  if (flyway.length > 0) found.set("flyway", flyway);
  const golang = names.filter((name) => GOLANG_MIGRATE_FILE.test(name));
  if (golang.length > 0) found.set("golang-migrate", golang);
  const dbmate: string[] = [];
  for (const name of names
    .filter(
      (name) => NUMBERED_SQL_FILE.test(name) && !GOLANG_MIGRATE_FILE.test(name),
    )
    .slice(0, MAXIMUM_SNIFFED_FILES)) {
    const head = await readHead(join(directory, name));
    if (head !== null && DBMATE_MARKER.test(head)) dbmate.push(name);
  }
  if (dbmate.length > 0) found.set("dbmate", dbmate);
  const formats: DetectedMigrationFormat[] = [];
  for (const [kind, evidence] of found)
    formats.push({
      kind,
      name: NAMES[kind],
      migrationDirectory: folder,
      evidence: evidence.slice(0, 3).map((name) => `${folder}/${name}`),
      problem: await namingProblem(kind, directory, folder),
      ...(kind === "golang-migrate"
        ? {}
        : {
            sqliteProblem: await sqliteNamingProblem(kind, directory, folder),
          }),
    });
  return formats;
};

/** Every format found, in folder order; empty when the project shows none. */
export const detectMigrationFormats = async (
  root: string,
): Promise<DetectedMigrationFormat[]> =>
  (await Promise.all(FOLDERS.map((folder) => formatsIn(root, folder)))).flat();
