/**
 * A SQLite project's migration format, on the parent side: the field each worker
 * job carries, and the check that the tool's own history rows list exactly the
 * migrations in Rehearsal's journal. The worker reports dbmate's versions or a
 * digest of each Flyway row; only this module compares them, and it never prints
 * them.
 */
import { createHash } from "node:crypto";
import type { SqliteMigrationFormat } from "../../project/configuration/configuration_migration_format.mjs";
import { flywayChecksum } from "../../runtime/migrations/formats/flyway_checksum.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import type {
  SqliteWorkerDrizzleDriver,
  SqliteWorkerResult,
} from "./sqlite_worker_contract.mjs";
import { prismaMigrationName } from "../../runtime/migrations/formats/prisma_sqlite_format.mjs";
import {
  flywaySqliteHistoryEntry,
  prismaSqliteHistoryEntry,
} from "./sqlite_worker_formats.mjs";

/** The worker job fields for a configured format; nothing when there is none. */
export const sqliteWorkerFormat = (
  format: SqliteMigrationFormat | null | undefined,
): {
  readonly migrationFormat?: SqliteMigrationFormat["kind"];
  readonly drizzleDriver?: SqliteWorkerDrizzleDriver;
} =>
  format
    ? {
        migrationFormat: format.kind,
        ...(format.kind === "drizzle" && format.driver === "better-sqlite3"
          ? { drizzleDriver: format.driver }
          : {}),
      }
    : {};

/** A migration Rehearsal applied, with the text the tool's row was made from. */
export interface AppliedSqliteMigration {
  readonly filename: string;
  readonly sql: string;
  /** The SHA-256 of the file's bytes, which Drizzle and Prisma record. */
  readonly sha256?: string;
  /** Rehearsal's 14-digit version; Drizzle's row records it as `created_at`. */
  readonly version?: string;
}

/** The entry the worker reports for each applied file's history row. */
const expectedEntry = (
  format: SqliteMigrationFormat,
  { filename, sql, sha256, version: journalVersion }: AppliedSqliteMigration,
) => {
  if (format.kind === "dbmate") return /^([0-9]+)_/u.exec(filename)?.[1] ?? "";
  if (format.kind === "d1") return filename;
  // Both tools hash the file as it is on disk, byte-order mark included.
  const digest = sha256 ?? createHash("sha256").update(sql).digest("hex");
  if (format.kind === "drizzle")
    return filename === "" || !/^[0-9]{14}$/u.test(journalVersion ?? "")
      ? ""
      : `${digest}:${Number(journalVersion)}`;
  if (format.kind === "prisma") {
    const name = filename === "" ? undefined : prismaMigrationName(filename);
    return name === undefined ? "" : prismaSqliteHistoryEntry(name, digest);
  }
  const version = /^V([0-9]{14})__/u.exec(filename)?.[1];
  return version === undefined
    ? ""
    : flywaySqliteHistoryEntry({
        version,
        script: filename,
        checksum: flywayChecksum(sql),
        success: 1,
      });
};

const TOOL = {
  dbmate: {
    name: "dbmate",
    table: "schema_migrations",
    status: "`dbmate status`",
    kept: "the version column of schema_migrations",
  },
  flyway: {
    name: "Flyway",
    table: "flyway_schema_history",
    status: "`flyway info`",
    kept: "every column of flyway_schema_history",
  },
  d1: {
    name: "D1",
    table: "d1_migrations",
    status: "`wrangler d1 migrations list --local`",
    kept: "the name column of d1_migrations",
  },
  drizzle: {
    name: "Drizzle",
    table: "__drizzle_migrations",
    status:
      "`SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at`",
    kept: "the hash and created_at columns of __drizzle_migrations",
  },
  prisma: {
    name: "Prisma",
    table: "_prisma_migrations",
    status: "`prisma migrate status`",
    kept: "the migration_name, checksum, finished_at, rolled_back_at and started_at columns of _prisma_migrations",
  },
} as const;

/** Where the rows were read: each has its own remedy. */
export type SqliteToolHistoryStage = "baseline" | "draft" | "runtime";

const count = (n: number) =>
  n === 0 ? "no migrations" : n === 1 ? "1 migration" : `${n} migrations`;

const mismatch = (
  format: SqliteMigrationFormat,
  stage: SqliteToolHistoryStage,
  expected: number,
) => {
  const tool = TOOL[format.kind];
  if (stage === "baseline")
    return new RehearsalError({
      category: "baseline_invalid",
      code: "SQLITE_TOOL_HISTORY_MISMATCH",
      message: `The ${tool.name} ${tool.table} table in the baseline records does not match the migration ledger, which lists ${count(expected)}, so ${tool.name} would treat a different set as applied${format.kind === "flyway" ? " or refuse a changed file" : ""}.`,
      refused: "No baseline was created and the active baseline is unchanged.",
      suggestions: [
        `List in the ledger exactly the migrations ${tool.name} has applied to the source database, in order; ${tool.status} shows them.`,
        `Keep ${tool.kept} in the privacy policy with the action KEEP.`,
        ...(format.kind === "flyway"
          ? [
              "Keep each applied migration file exactly as Flyway applied it; Flyway checks its checksum.",
            ]
          : []),
      ],
    });
  return new RehearsalError({
    category: "migration_verification_failure",
    code: "SQLITE_TOOL_HISTORY_MISMATCH",
    message:
      stage === "draft"
        ? `The drafted database's ${tool.name} ${tool.table} table does not list exactly the migrations it was built from.`
        : `${tool.name}'s ${tool.table} table differs from the migrations Rehearsal applied.`,
    refused:
      stage === "draft"
        ? "Rehearsal did not write a draft file."
        : "The sandbox was kept for review; reset or discard it before rehearsing again.",
    suggestions: [
      `Check whether a migration changes the ${tool.table} table itself; ${tool.name} owns that table.`,
    ],
  });
};

/**
 * Refuse when the tool's history differs from the migrations Rehearsal recorded.
 * `applied` holds the files of the journal the result describes, in order; a
 * draft has no journal, so its caller passes the files it was built from.
 */
export const assertSqliteToolHistory = (
  format: SqliteMigrationFormat | null | undefined,
  result: Pick<SqliteWorkerResult, "toolHistory">,
  applied: readonly AppliedSqliteMigration[],
  stage: SqliteToolHistoryStage,
) => {
  if (!format) return;
  const expected = applied.map((file) => expectedEntry(format, file));
  const actual = result.toolHistory ?? [];
  if (
    actual.length !== expected.length ||
    actual.some((entry, index) => entry === "" || entry !== expected[index])
  )
    throw mismatch(format, stage, expected.length);
};

/**
 * The files behind a journal, in its order. A journal entry with no matching
 * current file stays in as an empty text, so the comparison fails.
 */
export const appliedSqliteMigrations = (
  history: readonly { readonly filename: string; readonly sha256: string }[],
  files: readonly {
    readonly filename: string;
    readonly sha256: string;
    readonly sql: string;
    readonly version?: string;
  }[],
): AppliedSqliteMigration[] =>
  history.map(({ filename, sha256 }) => {
    const file = files.find(
      (candidate) =>
        candidate.filename === filename && candidate.sha256 === sha256,
    );
    return {
      filename: file ? filename : "",
      sql: file?.sql ?? "",
      ...(file ? { sha256 } : {}),
      ...(file?.version === undefined ? {} : { version: file.version }),
    };
  });
