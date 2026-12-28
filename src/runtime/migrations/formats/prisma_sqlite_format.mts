/**
 * Prisma Migrate folders on SQLite, read the way Prisma 7.10.1's `migrate deploy`
 * reads them: each subfolder of the migrations folder is one migration, applied in
 * the order of the folder names, with its SQL in `migration.sql`, and
 * `migration_lock.toml` names the provider. Prisma records each migration in
 * `_prisma_migrations` with the SHA-256 of `migration.sql` as its checksum.
 *
 * Rehearsal names each migration after its folder, with `.sql` added, and keeps
 * 14-digit versions in its history: the folder's leading number, padded.
 */
import { fileURLToPath } from "node:url";
import { RehearsalError } from "../../../shared/diagnostics.mjs";

/** The file Prisma runs in each migration folder. */
export const PRISMA_MIGRATION_FILE = "migration.sql";
/** The lock file Prisma keeps at the top of the migrations folder. */
export const PRISMA_LOCK_FILE = "migration_lock.toml";
export const PRISMA_LOCK_MAXIMUM_BYTES = 64 * 1024;

/**
 * Prisma's SQLite history table, as its schema engine creates it; Rehearsal creates
 * it only when the file has none, so `sqlite_schema` matches a Prisma-built file.
 */
export const PRISMA_SQLITE_HISTORY_TABLE_SQL = `CREATE TABLE "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT current_timestamp,
    "applied_steps_count"   INTEGER UNSIGNED NOT NULL DEFAULT 0
)`;

/** Folder names Rehearsal can keep in its history: a leading number and a name. */
const FOLDER = /^([0-9]{1,14})_([A-Za-z0-9_-]{1,180})$/u;

export interface PrismaSqliteMigrationName {
  /** The folder name with `.sql` added, as Rehearsal's history names it. */
  readonly filename: string;
  /** Where the SQL is, relative to the migrations folder. */
  readonly source: string;
  readonly version: string;
  readonly name: string;
}

export const prismaSqliteRefusal = (
  folder: string,
  problem: string,
  suggestion: string,
) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "PRISMA_MIGRATION_UNREADABLE",
    message: `The Prisma migrations folder ${folder} ${problem}.`,
    expected:
      "a folder for each migration, named <number>_<name> and holding migration.sql, as prisma migrate dev writes them",
    refused: "No migration SQL was started.",
    suggestions: [suggestion],
  });

/** The provider a Prisma migrations folder must name, and the database it is for. */
export interface PrismaProvider {
  readonly provider: "sqlite" | "mysql";
  readonly label: string;
}

const SQLITE_PROVIDER: PrismaProvider = { provider: "sqlite", label: "SQLite" };

/**
 * The migrations in a Prisma folder, in the order Prisma applies them. `entries`
 * are the folder's top-level names; `lock` is `migration_lock.toml`'s bytes, or
 * null when the folder has none. MySQL and MariaDB projects both name `mysql`.
 */
export const prismaSqliteMigrationNames = (
  directory: URL,
  entries: readonly { readonly name: string; readonly directory: boolean }[],
  lock: Buffer | null,
  database: PrismaProvider = SQLITE_PROVIDER,
): readonly PrismaSqliteMigrationName[] => {
  const folder = fileURLToPath(directory);
  if (lock !== null) {
    let text: string | null;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(lock);
    } catch {
      text = null;
    }
    const provider = text?.match(/^\s*provider\s*=\s*"([^"\n]*)"/mu)?.[1];
    if (provider !== database.provider)
      throw prismaSqliteRefusal(
        folder,
        `has a ${PRISMA_LOCK_FILE} that ${provider === undefined ? "names no provider" : `names the ${JSON.stringify(provider)} provider`}, so Prisma would refuse to apply it to ${database.label}`,
        `Create the migrations with provider = "${database.provider}", or set migrationDirectory to the folder of this database.`,
      );
  }
  // Prisma applies every subfolder, sorted by name; files beside them are skipped.
  const folders = entries
    .filter((entry) => entry.directory)
    .map((entry) => entry.name)
    .sort();
  const names: PrismaSqliteMigrationName[] = [];
  let previous: string | null = null;
  for (const name of folders) {
    const match = FOLDER.exec(name);
    if (!match)
      throw prismaSqliteRefusal(
        folder,
        `has the folder ${JSON.stringify(name)}, whose name isn't a number, an underscore and a name of letters, digits, underscores and hyphens`,
        "Rename the folder as prisma migrate dev names one, such as 20260101000000_create_books, or move folders that are not migrations out of the migrations folder.",
      );
    const version = match[1]!.padStart(14, "0");
    // Prisma sorts the names as text; the padded numbers must keep that order.
    if (previous !== null && version <= previous)
      throw prismaSqliteRefusal(
        folder,
        `has the folder ${JSON.stringify(name)}, whose number doesn't follow the folder before it in name order, so Rehearsal's history couldn't keep Prisma's order`,
        "Give each migration folder a number that is larger than the one before it and has the same number of digits, as prisma migrate dev does.",
      );
    previous = version;
    names.push({
      filename: `${name}.sql`,
      source: `${name}/${PRISMA_MIGRATION_FILE}`,
      version,
      name: match[2]!,
    });
  }
  return names;
};

/** The refusal for a migration folder without `migration.sql`, which Prisma refuses too. */
export const prismaMissingMigrationFile = (directory: URL, name: string) =>
  prismaSqliteRefusal(
    fileURLToPath(directory),
    `has the folder ${JSON.stringify(name)} without ${PRISMA_MIGRATION_FILE}, which Prisma refuses`,
    `Restore ${name}/${PRISMA_MIGRATION_FILE}, or delete the folder if it is not a migration.`,
  );

/** The `migration_name` Prisma records for a migration Rehearsal names `<folder>.sql`. */
export const prismaMigrationName = (filename: string): string | undefined => {
  const name = filename.endsWith(".sql") ? filename.slice(0, -4) : "";
  return FOLDER.test(name) ? name : undefined;
};
