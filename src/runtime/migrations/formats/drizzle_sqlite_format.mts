/**
 * Drizzle Kit migration folders on SQLite, read the way drizzle-orm 0.45.4's
 * migrator reads them (`readMigrationFiles` in `migrator.js`): `meta/_journal.json`
 * lists the migrations in order, each `<tag>.sql` at the top of the folder is split
 * at every `--> statement-breakpoint`, and each section is sent to SQLite as one
 * statement. The migrator applies every listed migration whose journal `when` is
 * later than the newest `created_at` in `__drizzle_migrations`, all in one
 * transaction, and records each with the SHA-256 of its file and its `when`.
 *
 * Rehearsal keeps 14-digit versions in its history, so a migration's `when`, a time
 * in milliseconds, is padded to 14 digits there.
 */
import { fileURLToPath } from "node:url";
import { RehearsalError } from "../../../shared/diagnostics.mjs";

/** Where drizzle-orm splits a migration into statements. */
export const DRIZZLE_BREAKPOINT = "--> statement-breakpoint";
/** The journal drizzle-orm reads, relative to the migrations folder. */
export const DRIZZLE_JOURNAL = "meta/_journal.json";
export const DRIZZLE_JOURNAL_MAXIMUM_BYTES = 1024 * 1024;

/**
 * drizzle-orm's SQLite history table, as the SQLite dialect's `migrate` creates it
 * (better-sqlite3, Bun, sql.js and the other synchronous drivers). SQLite stores
 * this text without `IF NOT EXISTS`, so `sqlite_schema` matches a Drizzle-built
 * file. `id SERIAL` is not SQLite's rowid alias, so Drizzle's rows leave it empty.
 */
export const DRIZZLE_SQLITE_HISTORY_TABLE_SQL = `
\t\t\tCREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
\t\t\t\tid SERIAL PRIMARY KEY,
\t\t\t\thash text NOT NULL,
\t\t\t\tcreated_at numeric
\t\t\t)
\t\t`;

/** Tags Drizzle Kit writes, and that stay one file name in a baseline. */
const TAG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/u;
/** A file name Rehearsal's history can keep for a Drizzle migration. */
export const DRIZZLE_FILE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}\.sql$/u;

export interface DrizzleSqliteMigrationName {
  readonly filename: string;
  readonly version: string;
  readonly name: string;
}

const refusal = (folder: string, problem: string, suggestion: string) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "DRIZZLE_MIGRATION_UNREADABLE",
    message: `The Drizzle migrations folder ${folder} ${problem}.`,
    expected:
      "a meta/_journal.json from drizzle-kit generate and a <tag>.sql file for each entry",
    refused: "No migration SQL was started.",
    suggestions: [suggestion],
  });

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** The journal dialects a database reads, and how a refusal names them. */
export interface DrizzleDialects {
  readonly dialects: readonly string[];
  readonly described: string;
}

const SQLITE_DIALECTS: DrizzleDialects = {
  dialects: ["sqlite", "turso"],
  described: "the sqlite or turso dialect",
};

/**
 * The migrations a Drizzle Kit journal lists, in its order, checked against the
 * folder's top-level file names. `journal` is the journal's bytes, or null when the
 * folder has none. MySQL and MariaDB projects use the `mysql` dialect.
 */
export const drizzleSqliteMigrationNames = (
  directory: URL,
  files: readonly string[],
  journal: Buffer | null,
  database: DrizzleDialects = SQLITE_DIALECTS,
): readonly DrizzleSqliteMigrationName[] => {
  const folder = fileURLToPath(directory);
  const regenerate =
    "Generate the migrations with `drizzle-kit generate`, which writes the journal and each file together.";
  if (journal === null)
    throw refusal(
      folder,
      "has no meta/_journal.json, which Drizzle reads to find its migrations",
      regenerate,
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(journal),
    );
  } catch {
    parsed = undefined;
  }
  const entries = plain(parsed) ? parsed.entries : undefined;
  if (
    !plain(parsed) ||
    typeof parsed.dialect !== "string" ||
    !database.dialects.includes(parsed.dialect) ||
    !Array.isArray(entries) ||
    entries.length === 0 ||
    entries.length > 1000
  )
    throw refusal(
      folder,
      `has a meta/_journal.json Rehearsal doesn't read: it needs ${database.described} and between 1 and 1,000 entries`,
      regenerate,
    );
  const names: DrizzleSqliteMigrationName[] = [];
  const tags = new Set<string>();
  let previous = 0;
  for (const entry of entries as unknown[]) {
    const tag = plain(entry) ? entry.tag : undefined;
    const when = plain(entry) ? entry.when : undefined;
    if (
      typeof tag !== "string" ||
      !TAG.test(tag) ||
      typeof when !== "number" ||
      !Number.isSafeInteger(when) ||
      when <= 0 ||
      when > 99_999_999_999_999
    )
      throw refusal(
        folder,
        `lists an entry Rehearsal doesn't read in meta/_journal.json${typeof tag === "string" ? `, ${JSON.stringify(tag)}` : ""}: each needs a tag of letters, digits, underscores and hyphens and a when in milliseconds`,
        regenerate,
      );
    if (tags.has(tag))
      throw refusal(
        folder,
        `lists ${JSON.stringify(tag)} twice in meta/_journal.json, so Drizzle would apply it twice`,
        regenerate,
      );
    if (when <= previous)
      throw refusal(
        folder,
        `lists ${JSON.stringify(tag)} in meta/_journal.json with a when no later than the entry before it, so Drizzle would skip it once the earlier one is applied`,
        "Keep each journal entry's when later than the one before it, as drizzle-kit generate writes them.",
      );
    if (!files.includes(`${tag}.sql`))
      throw refusal(
        folder,
        `lists ${JSON.stringify(tag)} in meta/_journal.json, but has no ${tag}.sql, so Drizzle would stop before applying anything`,
        regenerate,
      );
    tags.add(tag);
    previous = when;
    names.push({
      filename: `${tag}.sql`,
      version: String(when).padStart(14, "0"),
      name: tag,
    });
  }
  const unlisted = files
    .filter((name) => name.endsWith(".sql") && !tags.has(name.slice(0, -4)))
    .sort()[0];
  if (unlisted !== undefined)
    throw refusal(
      folder,
      `has ${JSON.stringify(unlisted)}, which meta/_journal.json doesn't list, so Drizzle would never apply it`,
      "Move SQL files that are not Drizzle migrations out of the migrations folder, or generate them with drizzle-kit generate.",
    );
  return names;
};
