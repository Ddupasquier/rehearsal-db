/**
 * Sense a Prisma Migrate project on SQLite: a schema whose datasource provider is
 * `sqlite`, the migrations folder Prisma keeps beside it or the one
 * `prisma.config.*` names, and the local file a `file:` URL names. Configuration is
 * read as bounded text by the caller and never run; a URL read from the environment
 * is not followed, and no link is followed.
 */

import { constants } from "node:fs";
import { open, opendir } from "node:fs/promises";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { metadataKind } from "./project_discovery_metadata.mjs";
import type { DetectedMigrationFormat } from "./project_migration_format_detection.mjs";
import {
  PRISMA_LOCK_FILE,
  PRISMA_LOCK_MAXIMUM_BYTES,
  prismaMissingMigrationFile,
} from "../../runtime/migrations/formats/prisma_sqlite_format.mjs";
import { sqliteMigrationNames } from "../../targets/sqlite/sqlite_migration_names.mjs";

const MAXIMUM_FOLDER_ENTRIES = 500;

/** The configuration files Prisma 7 reads at the project root. */
export const PRISMA_CONFIGS = ["ts", "mts", "cts", "js", "mjs", "cjs"].map(
  (extension) => `prisma.config.${extension}`,
);

/** A project-relative path, or null for one that leaves the project. */
const inProject = (from: string, path: string): string | null => {
  const normalized = posix.normalize(posix.join(from, path));
  return normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    posix.isAbsolute(path) ||
    normalized.includes("\0")
    ? null
    : normalized.replace(/\/$/u, "");
};

/** The local file a `file:` URL names, relative to `from`, or null. */
const fileUrlPath = (from: string, url: string | undefined) => {
  if (url === undefined || !/^file:/iu.test(url)) return null;
  const file = url.replace(/^file:/iu, "").replace(/[?#].*$/u, "");
  return file === "" || file === ":memory:" || file.startsWith("//")
    ? null
    : inProject(from, file);
};

/** What a Prisma 7 `prisma.config.*` says, written as literal strings. */
export interface PrismaConfigFacts {
  /** The project-relative file its datasource URL names, or null. */
  readonly database: string | null;
  /** The project-relative migrations folder it names, or null. */
  readonly migrationDirectory: string | null;
  /** The project-relative schema it names, or null. */
  readonly schema: string | null;
}

/**
 * The SQLite file, migrations folder and schema a `prisma.config.*` names, when they
 * are strings written in the file. Paths are taken from the project root, where the
 * file is.
 */
export const prismaConfigFacts = (config: string): PrismaConfigFacts => {
  const datasource = config.match(/\bdatasource\s*:\s*\{([^}]*)\}/u)?.[1];
  const migrations = config.match(/\bmigrations\s*:\s*\{([^}]*)\}/u)?.[1];
  const string = (text: string | undefined, key: string) =>
    text?.match(
      new RegExp(`\\b${key}\\s*:\\s*["'\`]([^"'\`\\n]+)["'\`]`, "u"),
    )?.[1];
  const migrationPath = string(migrations, "path");
  const schema = string(config, "schema");
  return {
    database: fileUrlPath(".", string(datasource, "url")),
    migrationDirectory:
      migrationPath === undefined ? null : inProject(".", migrationPath),
    schema: schema === undefined ? null : inProject(".", schema),
  };
};

/** The file a Prisma 6 schema's `url = "file:..."` names, taken from the schema's folder. */
export const prismaSchemaDatabase = (schemaPath: string, datasource: string) =>
  fileUrlPath(
    posix.dirname(schemaPath),
    datasource.match(/\burl\s*=\s*"([^"\n]+)"/u)?.[1],
  );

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
export const isRealFolder = async (root: string, folder: string) => {
  const parts = folder.split("/");
  for (let index = 1; index <= parts.length; index++)
    if (
      (await metadataKind(root, parts.slice(0, index).join("/"))) !==
      "directory"
    )
      return false;
  return true;
};

/** The refusal a Prisma rehearsal would give for the folder, or null. */
const folderProblem = async (
  root: string,
  folder: string,
): Promise<string | null> => {
  const directory = join(root, folder);
  const entries: { name: string; directory: boolean }[] = [];
  let visited = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (++visited > MAXIMUM_FOLDER_ENTRIES) return null;
      entries.push({ name: entry.name, directory: entry.isDirectory() });
    }
    const lock =
      (await metadataKind(root, `${folder}/${PRISMA_LOCK_FILE}`)) === "file"
        ? await readSmallFile(
            join(directory, PRISMA_LOCK_FILE),
            PRISMA_LOCK_MAXIMUM_BYTES,
          )
        : null;
    const names = sqliteMigrationNames(
      directory,
      entries,
      { kind: "prisma" },
      lock,
    );
    for (const { source } of names)
      if (
        source !== undefined &&
        (await metadataKind(root, `${folder}/${source}`)) !== "file"
      )
        throw prismaMissingMigrationFile(
          pathToFileURL(`${directory}/`),
          source.split("/")[0]!,
        );
    return null;
  } catch (error) {
    // The config this lands in is committed: name the folder within the project.
    return (error instanceof Error ? error.message : String(error))
      .replaceAll(`${directory}/`, `${folder}/`)
      .replaceAll(directory, folder);
  }
};

/**
 * The migrations folder of a SQLite Prisma schema, as a SQLite format: `schema` is
 * the schema file and `config` the `prisma.config.*` that named the folder, if any.
 */
export const detectPrismaSqliteMigrationFormat = async (
  root: string,
  schema: string,
  config: string | null,
  folder: string,
): Promise<DetectedMigrationFormat> => ({
  kind: "prisma",
  name: "Prisma",
  migrationDirectory: folder,
  evidence: [
    schema,
    ...(config ? [config] : []),
    `${folder}/${PRISMA_LOCK_FILE}`,
  ],
  problem: `${schema} sets the sqlite provider, so these Prisma migrations rehearse only with the SQLite database choice.`,
  sqliteProblem: await folderProblem(root, folder),
});
