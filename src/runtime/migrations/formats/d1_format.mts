/**
 * Cloudflare D1 migration folders, read the way wrangler 4.177.0 reads them for
 * `wrangler d1 migrations apply --local` (`src/d1/migrations/helpers.ts`): every
 * `*.sql` file at the top of the folder, in the order of its leading number. A
 * subfolder is never read with the default `migrations_pattern`. Each file runs
 * with an `INSERT INTO "d1_migrations" (name)` of its file name in one batch,
 * which D1 applies atomically, so a file and its row land together.
 *
 * Rehearsal keeps 14-digit versions in its history, so a D1 file's number is
 * padded to 14 digits there: `0001_create_books.sql` is version 00000000000001.
 * The file name is what D1's own table records.
 */
import { fileURLToPath } from "node:url";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
import type { MigrationFileNaming } from "../migration_history.mjs";

/** `wrangler d1 migrations create` names: a number, an underscore and the name. */
export const D1_FILE = /^([0-9]{1,14})_([A-Za-z0-9_-]+)\.sql$/u;

/**
 * wrangler's history table, as `getCreateMigrationsTableQuery` creates it. SQLite
 * stores this text without `IF NOT EXISTS`, so `sqlite_schema` matches a
 * wrangler-built file.
 */
export const D1_HISTORY_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "d1_migrations"(
\t\tid         INTEGER PRIMARY KEY AUTOINCREMENT,
\t\tname       TEXT UNIQUE,
\t\tapplied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`;

/** The version Rehearsal's history keeps for a D1 file name, or null. */
export const d1Version = (filename: string) => {
  const match = D1_FILE.exec(filename);
  return match ? match[1]!.padStart(14, "0") : null;
};

const refusal = (directory: URL, filename: string, problem: string) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "D1_MIGRATION_UNREADABLE",
    message: `The D1 migrations folder ${fileURLToPath(directory)} has ${JSON.stringify(filename)}, which ${problem}.`,
    expected: "NNNN_name.sql, as wrangler d1 migrations create names it",
    actual: filename,
    refused: "No migration SQL was started.",
    suggestions: [
      "Name each migration as `wrangler d1 migrations create` does, for example 0001_create_books.sql.",
      "Move SQL files that are not migrations out of the migrations folder.",
    ],
  });

export const D1_NAMING: MigrationFileNaming = Object.freeze({
  lists: (filename: string) => filename.endsWith(".sql"),
  parse: (filename: string, directory: URL) => {
    const match = D1_FILE.exec(filename);
    if (!match)
      throw refusal(
        directory,
        filename,
        /^[0-9]+_/u.test(filename)
          ? "has a name with characters other than letters, digits, underscores and hyphens, or a number longer than 14 digits"
          : "has no leading number, so wrangler would apply it after every numbered file",
      );
    return { version: match[1]!.padStart(14, "0"), name: match[2]! };
  },
  // wrangler orders by the number, Rehearsal's history by the padded version; with
  // one width for every number the two orders agree.
  check: (filenames: readonly string[], directory: URL) => {
    const seen = new Map<string, string>();
    for (const filename of filenames) {
      const version = d1Version(filename);
      if (version === null) continue;
      if (seen.has(version))
        throw refusal(
          directory,
          filename,
          `has the same number as ${JSON.stringify(seen.get(version))}. wrangler would apply both, but Rehearsal needs one file per number`,
        );
      seen.set(version, filename);
    }
    const widths = new Set(
      filenames.flatMap((name) => {
        const match = D1_FILE.exec(name);
        return match ? [match[1]!.length] : [];
      }),
    );
    if (widths.size > 1) {
      const first = filenames.find((name) => D1_FILE.test(name))!;
      throw refusal(
        directory,
        first,
        "numbers its migrations with a different number of digits than another file there. Rehearsal needs one width, such as 0001, for every file",
      );
    }
  },
});
