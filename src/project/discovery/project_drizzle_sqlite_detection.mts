/**
 * Sense a Drizzle Kit project on SQLite: a `drizzle.config.*` whose dialect is
 * `sqlite` or `turso`, the migrations folder its `out` names, and the local file its
 * `dbCredentials.url` names. The configuration is read as bounded text by the
 * caller and never run; only the `driver` and the database URL's kind and local path
 * are kept from it. A remote libSQL or Turso URL is never read or kept. No link is
 * followed.
 */

import { constants } from "node:fs";
import { open, opendir } from "node:fs/promises";
import { join, posix } from "node:path";
import { metadataKind } from "./project_discovery_metadata.mjs";
import type { DetectedMigrationFormat } from "./project_migration_format_detection.mjs";
import {
  DRIZZLE_JOURNAL,
  DRIZZLE_JOURNAL_MAXIMUM_BYTES,
} from "../../runtime/migrations/formats/drizzle_sqlite_format.mjs";
import { sqliteMigrationNames } from "../../targets/sqlite/sqlite_migration_names.mjs";

const MAXIMUM_FOLDER_ENTRIES = 500;
/** URL schemes @libsql/client sends over the network. */
const REMOTE = /^(?:libsql|https?|wss?):/iu;

/** What a Drizzle configuration says about its SQLite database. */
export interface DrizzleSqliteDatabase {
  /** The project-relative file a local URL names, or null. */
  readonly path: string | null;
  /** Whether the URL names a remote libSQL or Turso database. */
  readonly remote: boolean;
}

/**
 * The database a Drizzle configuration's `dbCredentials.url` names, when it is a
 * string written in the file. drizzle-kit resolves a relative path from the folder
 * it runs in, the project root. A value read from the environment is not followed.
 */
export const drizzleSqliteDatabase = (
  config: string,
): DrizzleSqliteDatabase => {
  const credentials = config.match(/\bdbCredentials\s*:\s*\{([^}]*)\}/u)?.[1];
  const url = credentials?.match(/\burl\s*:\s*["'`]([^"'`\n]+)["'`]/u)?.[1];
  if (url === undefined) return { path: null, remote: false };
  if (REMOTE.test(url)) return { path: null, remote: true };
  const file = url.replace(/^file:/iu, "").replace(/[?#].*$/u, "");
  const normalized = posix.normalize(file);
  return {
    path:
      file === "" ||
      file === ":memory:" ||
      file.startsWith("//") ||
      normalized === "." ||
      normalized === ".." ||
      normalized.startsWith("../") ||
      posix.isAbsolute(normalized) ||
      normalized.includes("\0")
        ? null
        : normalized,
    remote: false,
  };
};

/** The bytes of a regular file of at most `maximumBytes`, without following a link. */
const readSmallFile = async (
  path: string,
  maximumBytes: number,
): Promise<Buffer | null> => {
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
    const info = await handle.stat();
    if (!info.isFile() || info.size > maximumBytes) return null;
    const buffer = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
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

/** The refusal a Drizzle rehearsal would give for the folder and its journal. */
const journalProblem = async (
  root: string,
  folder: string,
): Promise<string | null> => {
  if (!(await isRealFolder(root, folder)))
    return `No ${folder} folder was found. Create your first migration with \`drizzle-kit generate\`, or set migrationDirectory to the folder out names.`;
  const directory = join(root, folder);
  const entries: { name: string; directory: boolean }[] = [];
  let visited = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (++visited > MAXIMUM_FOLDER_ENTRIES) return null;
      entries.push({ name: entry.name, directory: entry.isDirectory() });
    }
    const journal =
      (await isRealFolder(root, `${folder}/meta`)) &&
      (await metadataKind(root, `${folder}/${DRIZZLE_JOURNAL}`)) === "file"
        ? await readSmallFile(
            join(directory, DRIZZLE_JOURNAL),
            DRIZZLE_JOURNAL_MAXIMUM_BYTES,
          )
        : null;
    sqliteMigrationNames(directory, entries, { kind: "drizzle" }, journal);
    return null;
  } catch (error) {
    // The config this lands in is committed: name the folder within the project.
    return (error instanceof Error ? error.message : String(error))
      .replaceAll(`${directory}/`, `${folder}/`)
      .replaceAll(directory, folder);
  }
};

/**
 * The driver setup proposes for a Drizzle configuration that leaves the choice to
 * drizzle-kit, from the packages `package.json` lists: `drizzle-kit migrate` uses
 * `@libsql/client` when it is installed, else `better-sqlite3`. Project code that
 * calls a migrator itself is not read, so the choice is kept as a note to confirm.
 */
const proposedDriver = (
  dependencies: Readonly<Record<string, string>>,
): Pick<DetectedMigrationFormat, "sqliteDriver" | "sqliteNote"> => {
  if (!Object.hasOwn(dependencies, "better-sqlite3")) return {};
  return Object.hasOwn(dependencies, "@libsql/client")
    ? {
        sqliteNote:
          'package.json has both @libsql/client and better-sqlite3. drizzle-kit migrate uses @libsql/client, with foreign keys off while migrations run, and Rehearsal does the same. If this project applies them with drizzle-orm\'s better-sqlite3 migrator instead, add driver: "better-sqlite3" to migrationFormat.',
      }
    : {
        sqliteDriver: "better-sqlite3",
        sqliteNote:
          'package.json has better-sqlite3 and not @libsql/client, so Drizzle applies these files with foreign keys on, and driver: "better-sqlite3" makes Rehearsal do the same. Remove driver if this project turns foreign keys off around migrate(), or applies its migrations with @libsql/client.',
      };
};

/**
 * The Drizzle migrations folder of a SQLite Drizzle configuration, as a SQLite
 * format: `name` is the configuration file and `folder` the project-relative folder
 * its `out` names. `dependencies` are the packages to choose the driver from, empty
 * when the configuration names its own.
 */
export const detectDrizzleSqliteMigrationFormat = async (
  root: string,
  name: string,
  folder: string,
  dependencies: Readonly<Record<string, string>>,
): Promise<DetectedMigrationFormat> => ({
  kind: "drizzle",
  name: "Drizzle",
  migrationDirectory: folder,
  evidence: [name, `${folder}/${DRIZZLE_JOURNAL}`],
  problem: `${name} sets a SQLite dialect, so these Drizzle migrations rehearse only with the SQLite database choice.`,
  sqliteProblem: await journalProblem(root, folder),
  ...proposedDriver(dependencies),
});
