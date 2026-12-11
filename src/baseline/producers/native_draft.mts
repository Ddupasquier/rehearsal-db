/**
 * `baseline draft` for native Prisma Migrate 7 and Drizzle histories: the migration
 * files the draft database applies, and the native ledger and cutoff that
 * `baseline create` checks. The drafted ledger describes the throwaway database the
 * draft built from those files, never the project's own database.
 */
import { pathToFileURL } from "node:url";
import type { MigrationFileEntry } from "../../runtime/migrations/migration_history.mjs";
import type { MigrationCutoff } from "../../runtime/migrations/migration_identity.mjs";
import {
  readDrizzleMigrationInventory,
  verifyDrizzleMigrationLedger,
  type DrizzleMigrationEntry,
} from "../../runtime/migrations/native/drizzle/drizzle_history.mjs";
import {
  readPrismaMigrationInventory,
  verifyPrismaMigrationLedger,
} from "../../runtime/migrations/native/prisma/prisma_history.mjs";
import { draftError, resolveDraftThrough } from "./draft_common.mjs";

export type NativeDraftTool = "prisma" | "drizzle";

export interface NativeDraftHistory {
  readonly tool: NativeDraftTool;
  /** Every migration in order, as the draft database would apply it. */
  readonly files: readonly MigrationFileEntry[];
  /** What each migration is called: its Prisma folder or Drizzle SQL file. */
  readonly names: readonly string[];
  /** The index of the last migration the baseline includes. */
  readonly through: number;
  readonly cutoff: MigrationCutoff;
  /** The native ledger rows for the included migrations. */
  readonly ledger: (finishedAt: string) => readonly unknown[];
  /** Whether a ledger already records exactly the included migrations. */
  readonly records: (ledger: unknown) => boolean;
}

const readable = async <T,>(
  tool: NativeDraftTool,
  migrationDirectory: string,
  read: () => Promise<T>,
): Promise<T> => {
  try {
    return await read();
  } catch {
    throw draftError(
      "BASELINE_DRAFT_HISTORY_UNREADABLE",
      tool === "prisma"
        ? `Rehearsal could not read the Prisma migrations in ${migrationDirectory}.`
        : `Rehearsal could not read the Drizzle journal in ${migrationDirectory}.`,
      [
        tool === "prisma"
          ? 'Keep migration_lock.toml with provider = "postgresql" and one <14-digit version>_<name>/migration.sql folder per migration, as Prisma Migrate writes them.'
          : "Keep meta/_journal.json (journal version 7, postgresql dialect) and one <tag>.sql file per journal entry, as drizzle-kit generate writes them.",
      ],
      "Rehearsal did not run a migration or write a file.",
    );
  }
};
const matches = (check: () => unknown) => {
  try {
    check();
    return true;
  } catch {
    return false;
  }
};

const prismaHistory = async (
  directory: string,
  migrationDirectory: string,
  through: string,
): Promise<NativeDraftHistory> => {
  const { entries } = await readable("prisma", migrationDirectory, () =>
    readPrismaMigrationInventory(pathToFileURL(`${directory}/`)),
  );
  const names = entries.map((entry) => `${entry.version}_${entry.name}`);
  const index = resolveDraftThrough(entries, through, migrationDirectory, {
    names,
    accepts: "its folder name or 14-digit version",
  });
  const included = entries.slice(0, index + 1);
  return {
    tool: "prisma",
    files: entries,
    names,
    through: index,
    cutoff: included.at(-1)!.version,
    // Each row says the draft applied the exact file and nothing rolled back.
    ledger: (finishedAt) =>
      verifyPrismaMigrationLedger({
        rows: included.map((entry, position) => ({
          migration_name: names[position]!,
          checksum: entry.fileSha256,
          finished_at: finishedAt,
          rolled_back_at: null,
        })),
        entries,
      }),
    records: (ledger) =>
      matches(() => {
        if (
          verifyPrismaMigrationLedger({ rows: ledger, entries }).length !==
          included.length
        )
          throw new Error("A different number of migrations.");
      }),
  };
};

const drizzleHistory = async (
  directory: string,
  migrationDirectory: string,
  through: string,
): Promise<NativeDraftHistory> => {
  const { entries } = await readable("drizzle", migrationDirectory, () =>
    readDrizzleMigrationInventory(pathToFileURL(`${directory}/`)),
  );
  // The SQL file Drizzle applies, under its journal tag; its hash is the file's SHA-256.
  const files = entries.map(
    (entry: DrizzleMigrationEntry): MigrationFileEntry => ({
      version: entry.tag,
      name: entry.tag,
      filename: entry.filename,
      fileSha256: entry.hash,
    }),
  );
  const names = entries.map((entry) => entry.filename);
  const index = resolveDraftThrough(files, through, migrationDirectory, {
    names,
    accepts: "its journal tag or SQL file name",
  });
  const last = entries.at(-1)!;
  // baseline create requires every journal entry to be applied already.
  if (index !== entries.length - 1)
    throw draftError(
      "BASELINE_DRAFT_JOURNAL_INCOMPLETE",
      `A Drizzle baseline includes the whole journal, so --through must name its last migration, ${last.tag}.`,
      [
        `Run rehearsal baseline draft --through=${last.tag}.`,
        "Migrations you generate after the baseline become rehearsal candidates.",
      ],
      "Rehearsal did not run a migration or write a file.",
    );
  const rows = verifyDrizzleMigrationLedger({
    rows: entries.map((entry, position) => ({
      id: position + 1,
      hash: entry.hash,
      created_at: entry.when,
    })),
    entries,
  });
  return {
    tool: "drizzle",
    files,
    names,
    through: index,
    cutoff: { kind: "drizzle", idx: last.idx, when: last.when, tag: last.tag },
    ledger: () => rows,
    records: (ledger) =>
      matches(() => {
        if (
          verifyDrizzleMigrationLedger({ rows: ledger, entries }).length !==
          entries.length
        )
          throw new Error("A different number of migrations.");
      }),
  };
};

/** The migrations `--through` can name: every Prisma folder, or Drizzle's last entry. */
export const nativeDraftChoices = async (
  tool: NativeDraftTool,
  directory: string,
): Promise<readonly string[]> =>
  tool === "prisma"
    ? (
        await readPrismaMigrationInventory(pathToFileURL(`${directory}/`))
      ).entries.map((entry) => `${entry.version}_${entry.name}`)
    : (
        await readDrizzleMigrationInventory(pathToFileURL(`${directory}/`))
      ).entries
        .slice(-1)
        .map((entry) => entry.filename);

/** Read the native history and resolve `--through` before any database starts. */
export const readNativeDraftHistory = (
  tool: NativeDraftTool,
  {
    directory,
    migrationDirectory,
    through,
  }: { directory: string; migrationDirectory: string; through: string },
): Promise<NativeDraftHistory> =>
  (tool === "prisma" ? prismaHistory : drizzleHistory)(
    directory,
    migrationDirectory,
    through,
  );
