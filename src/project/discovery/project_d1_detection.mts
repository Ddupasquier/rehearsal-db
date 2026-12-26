/**
 * Sense a Cloudflare D1 project: a wrangler configuration that declares
 * `d1_databases`, and the local D1 files `wrangler d1 migrations apply --local` and
 * `wrangler dev` keep. The configuration is read as bounded text and never run; only
 * the D1 migration settings are looked for, and no other value is kept. No link is
 * followed.
 */

import { constants } from "node:fs";
import { open, opendir } from "node:fs/promises";
import { join, posix } from "node:path";
import { metadataKind } from "./project_discovery_metadata.mjs";
import type { DetectedMigrationFormat } from "./project_migration_format_detection.mjs";
import { sqliteMigrationNames } from "../../targets/sqlite/sqlite_migration_names.mjs";

/** The files wrangler 4.177.0 reads, in the order it looks for them. */
export const WRANGLER_CONFIGS = [
  "wrangler.json",
  "wrangler.jsonc",
  "wrangler.toml",
] as const;
/** Where wrangler keeps local D1 databases unless `--persist-to` moves them. */
export const D1_LOCAL_FOLDER =
  ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
const D1_LOCAL_FILE = /^[0-9a-f]{64}\.sqlite$/u;
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
const MAXIMUM_CONFIG_BYTES = 256 * 1024;
const MAXIMUM_FOLDER_ENTRIES = 500;
const MAXIMUM_DATABASES = 5;
const DEFAULT_MIGRATIONS = "migrations";

/** The first bytes of a regular file, without following a final link. */
const readHead = async (
  path: string,
  bytes: number,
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
    if (!info.isFile()) return null;
    const buffer = Buffer.alloc(Math.min(info.size, bytes));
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

/** The configuration text without comments, or null when absent or too large. */
const readConfig = async (
  root: string,
  name: (typeof WRANGLER_CONFIGS)[number],
): Promise<string | null> => {
  const bytes = await readHead(join(root, name), MAXIMUM_CONFIG_BYTES + 1);
  if (bytes === null || bytes.length > MAXIMUM_CONFIG_BYTES) return null;
  const text = bytes.toString("utf8");
  return name.endsWith(".toml")
    ? text.replace(/^[\t ]*#.*$/gmu, "")
    : text
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/(^|[^:"])\/\/.*$/gmu, "$1");
};

const settingValues = (text: string, toml: boolean, key: string) =>
  [
    ...text.matchAll(
      toml
        ? new RegExp(`(?:^|[\\s{,])${key}\\s*=\\s*["']([^"'\\n]*)["']`, "gmu")
        : new RegExp(`"${key}"\\s*:\\s*"([^"\\n]*)"`, "gu"),
    ),
  ].map((match) => match[1]!);

const projectRelative = (path: string): string | null => {
  const normalized = posix.normalize(path.replace(/^\.\//u, ""));
  return normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    posix.isAbsolute(normalized) ||
    normalized.includes("\0")
    ? null
    : normalized.replace(/\/$/u, "");
};

/** Local D1 files with a SQLite header, project-relative, at most five. */
export const findLocalD1Databases = async (root: string): Promise<string[]> => {
  if (!(await isRealFolder(root, D1_LOCAL_FOLDER))) return [];
  const names: string[] = [];
  let visited = 0;
  try {
    for await (const entry of await opendir(join(root, D1_LOCAL_FOLDER))) {
      if (++visited > MAXIMUM_FOLDER_ENTRIES) break;
      if (entry.isFile() && D1_LOCAL_FILE.test(entry.name))
        names.push(entry.name);
    }
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names.sort()) {
    const header = await readHead(
      join(root, D1_LOCAL_FOLDER, name),
      SQLITE_HEADER.length,
    );
    if (header?.equals(SQLITE_HEADER)) found.push(`${D1_LOCAL_FOLDER}/${name}`);
    if (found.length === MAXIMUM_DATABASES) break;
  }
  return found;
};

/** The refusal a D1 rehearsal would give for the folder's file names. */
const namingProblem = async (
  root: string,
  folder: string,
): Promise<string | null> => {
  if (!(await isRealFolder(root, folder)))
    return `No ${folder} folder was found. Create your first migration with \`wrangler d1 migrations create\`, or set migrationDirectory to your binding's migrations_dir.`;
  const directory = join(root, folder);
  const entries: { name: string; directory: boolean }[] = [];
  let visited = 0;
  try {
    for await (const entry of await opendir(directory)) {
      if (++visited > MAXIMUM_FOLDER_ENTRIES) return null;
      entries.push({ name: entry.name, directory: entry.isDirectory() });
    }
    sqliteMigrationNames(directory, entries, { kind: "d1" });
    return null;
  } catch (error) {
    // The config this lands in is committed: name the folder within the project.
    return (error instanceof Error ? error.message : String(error))
      .replaceAll(`${directory}/`, `${folder}/`)
      .replaceAll(directory, folder);
  }
};

/**
 * The D1 migration folder the first wrangler configuration declares, as a SQLite
 * format; null when no configuration declares `d1_databases`.
 */
export const detectD1MigrationFormat = async (
  root: string,
): Promise<DetectedMigrationFormat | null> => {
  for (const name of WRANGLER_CONFIGS) {
    const text = await readConfig(root, name);
    if (text === null) continue;
    const toml = name.endsWith(".toml");
    if (
      !(
        toml
          ? /(?:^\s*\[\[\s*(?:env\.[\w-]+\.)?d1_databases\s*\]\]|\bd1_databases\s*=)/mu
          : /"d1_databases"\s*:/u
      ).test(text)
    )
      // wrangler reads only the first configuration it finds.
      return null;
    const folders = [...new Set(settingValues(text, toml, "migrations_dir"))];
    const custom = ["migrations_table", "migrations_pattern"].filter(
      (key) => settingValues(text, toml, key).length > 0,
    );
    const folder = projectRelative(folders[0] ?? DEFAULT_MIGRATIONS);
    const problem =
      folder === null
        ? `${name} sets migrations_dir to a folder outside the project, which Rehearsal doesn't read.`
        : folders.length > 1
          ? `${name} sets more than one migrations_dir: ${folders.join(", ")}. Set migrationDirectory to the folder of the database this configuration rehearses.`
          : custom.length > 0
            ? `${name} sets ${custom.join(" and ")}, which Rehearsal doesn't read yet: it reads the files and the d1_migrations table wrangler uses by default.`
            : await namingProblem(root, folder);
    return {
      kind: "d1",
      name: "Cloudflare D1",
      migrationDirectory: folder ?? DEFAULT_MIGRATIONS,
      evidence: [name],
      problem:
        "Cloudflare D1 runs on SQLite, so its migrations rehearse only with the SQLite database choice.",
      sqliteProblem: problem,
    };
  }
  return null;
};
