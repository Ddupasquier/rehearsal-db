/**
 * Purpose: Read a MySQL or MariaDB project's migration folder the way its configured
 * format names it: plain SQL files, Prisma Migrate folders (`<folder>/migration.sql`,
 * with `migration_lock.toml` naming the `mysql` provider) or a Drizzle Kit journal
 * (`meta/_journal.json` with the `mysql` dialect and a `<tag>.sql` per entry). Each
 * entry carries the 14-digit version Rehearsal's history keeps, so the apply loop
 * never parses a version from a file name. See docs/mysql.md.
 */
import { createHash } from "node:crypto";
import { lstat, opendir, readFile } from "node:fs/promises";
import type { MysqlMigrationFormat } from "../../project/configuration/configuration_migration_format.mjs";
import {
  DRIZZLE_JOURNAL,
  DRIZZLE_JOURNAL_MAXIMUM_BYTES,
  drizzleSqliteMigrationNames,
} from "../../runtime/migrations/formats/drizzle_sqlite_format.mjs";
import {
  PRISMA_LOCK_FILE,
  PRISMA_LOCK_MAXIMUM_BYTES,
  prismaMissingMigrationFile,
  prismaSqliteMigrationNames,
} from "../../runtime/migrations/formats/prisma_sqlite_format.mjs";
import {
  readMigrationFileInventory,
  type MigrationFileEntry,
} from "../../runtime/migrations/migration_history.mjs";
import type { MysqlEngine } from "./mysql_server.mjs";

const MAXIMUM_ENTRIES = 1000;
const MAXIMUM_FILE_BYTES = 2 * 1024 * 1024;

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

const listEntries = async (directory: URL) => {
  const entries: { name: string; directory: boolean }[] = [];
  // Async iteration closes the descriptor on success and on refusal.
  for await (const entry of await opendir(directory)) {
    if (entries.length >= MAXIMUM_ENTRIES)
      throw new Error(
        "The migration folder has more than 1,000 entries; Rehearsal reads at most 1,000.",
      );
    entries.push({ name: entry.name, directory: entry.isDirectory() });
  }
  return entries;
};

/** A regular file's bytes, or null when it is missing. Links are refused, not followed. */
const readOptionalFile = async (
  path: URL,
  maximumBytes: number,
): Promise<Buffer | null> => {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stats === null) return null;
  if (!stats.isFile())
    throw new Error(
      `The migration folder's ${path.pathname.split("/").at(-1)} isn't a regular file.`,
    );
  if (stats.size > maximumBytes)
    throw new Error(
      `The migration folder's ${path.pathname.split("/").at(-1)} is larger than Rehearsal reads.`,
    );
  return readFile(path);
};

/**
 * Rehearsal compares a baseline's files with the folder in file-name order, so the
 * format's own order must be that order too: refused by name, before any SQL.
 */
const assertNameOrder = (
  directory: URL,
  filenames: readonly string[],
  tool: "Prisma" | "Drizzle",
) => {
  const byCodePoint = [...filenames].sort();
  const byLocale = [...filenames].sort((left, right) =>
    left.localeCompare(right),
  );
  const first = filenames.findIndex(
    (filename, index) =>
      filename !== byCodePoint[index] || filename !== byLocale[index],
  );
  if (first !== -1)
    throw new Error(
      `The ${tool} migrations in ${directory.pathname} don't sort by name in the order ${tool} applies them, from ${JSON.stringify(filenames[first])} on; Rehearsal keeps its history in name order. ${tool === "Drizzle" ? "Generate them with drizzle-kit's default index prefix" : "Give every folder a number with the same number of digits"}, then retry.`,
    );
};

const readEntries = async (
  directory: URL,
  names: readonly {
    filename: string;
    source?: string;
    version: string;
    name: string;
  }[],
  missing: (source: string) => Error,
  utf8Only = false,
): Promise<MigrationFileEntry[]> => {
  const entries: MigrationFileEntry[] = [];
  for (const { filename, source, version, name } of names) {
    const bytes = await readOptionalFile(
      new URL(source ?? filename, directory),
      MAXIMUM_FILE_BYTES,
    );
    if (bytes === null) throw missing(source ?? filename);
    if (utf8Only)
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error(
          `The Drizzle migration ${filename} isn't valid UTF-8 text, which Drizzle's migrator reads it as.`,
        );
      }
    entries.push({
      version,
      name,
      filename,
      fileSha256: sha256(bytes),
      ...(source === undefined ? {} : { source }),
    });
  }
  return entries;
};

/**
 * The migrations in `directory`, in the order the format applies them. Plain SQL
 * reads every `.sql` file as `YYYYMMDDHHMMSS_name.sql`; Prisma and Drizzle refuse,
 * by name and before any SQL, what their own tools would refuse or skip.
 */
export const readMysqlMigrationInventory = async (
  directory: URL,
  format: MysqlMigrationFormat | null | undefined,
  engine: MysqlEngine,
): Promise<MigrationFileEntry[]> => {
  if (!format) return readMigrationFileInventory(directory);
  const entries = await listEntries(directory);
  if (format.kind === "prisma") {
    // MariaDB projects name the mysql provider too: Prisma has no MariaDB provider.
    const names = prismaSqliteMigrationNames(
      directory,
      entries,
      await readOptionalFile(
        new URL(PRISMA_LOCK_FILE, directory),
        PRISMA_LOCK_MAXIMUM_BYTES,
      ),
      { provider: "mysql", label: engine.label },
    );
    assertNameOrder(
      directory,
      names.map(({ filename }) => filename),
      "Prisma",
    );
    return readEntries(directory, names, (source) =>
      prismaMissingMigrationFile(directory, source.split("/")[0]!),
    );
  }
  const names = drizzleSqliteMigrationNames(
    directory,
    entries.filter((entry) => !entry.directory).map(({ name }) => name),
    await readOptionalFile(
      new URL(DRIZZLE_JOURNAL, directory),
      DRIZZLE_JOURNAL_MAXIMUM_BYTES,
    ),
    { dialects: ["mysql"], described: "the mysql dialect" },
  );
  assertNameOrder(
    directory,
    names.map(({ filename }) => filename),
    "Drizzle",
  );
  return readEntries(
    directory,
    names,
    (source) =>
      new Error(
        `The Drizzle migration ${source} disappeared while Rehearsal read the folder.`,
      ),
    true,
  );
};
