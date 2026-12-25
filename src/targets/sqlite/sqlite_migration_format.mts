/**
 * A SQLite project's migration format, on the parent side: the field each worker
 * job carries, and the check that the tool's own history rows list exactly the
 * migrations in Rehearsal's journal. The worker reports versions; only this module
 * compares them, and it never prints them.
 */
import type { SqliteMigrationFormat } from "../../project/configuration/configuration_migration_format.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import type {
  SqliteHistoryEntry,
  SqliteWorkerResult,
} from "./sqlite_worker_contract.mjs";

/** The worker job field for a configured format; nothing when there is none. */
export const sqliteWorkerFormat = (
  format: SqliteMigrationFormat | null | undefined,
): { readonly migrationFormat?: SqliteMigrationFormat["kind"] } =>
  format ? { migrationFormat: format.kind } : {};

const versions = (history: readonly SqliteHistoryEntry[]) =>
  history.map(({ filename }) => /^([0-9]+)_/u.exec(filename)?.[1] ?? "");

/** Where the rows were read: each has its own remedy. */
export type SqliteToolHistoryStage = "baseline" | "draft" | "runtime";

const mismatch = (stage: SqliteToolHistoryStage, expected: number) =>
  stage === "baseline"
    ? new RehearsalError({
        category: "baseline_invalid",
        code: "SQLITE_TOOL_HISTORY_MISMATCH",
        message: `The dbmate schema_migrations table in the baseline records does not match the migration ledger, which lists ${expected === 0 ? "no migrations" : expected === 1 ? "1 migration" : `${expected} migrations`}, so dbmate would treat a different set as applied.`,
        refused:
          "No baseline was created and the active baseline is unchanged.",
        suggestions: [
          "List in the ledger exactly the migrations dbmate has applied to the source database, in order; `dbmate status` shows them.",
          "Keep the version column of schema_migrations in the privacy policy with the action KEEP.",
        ],
      })
    : new RehearsalError({
        category: "migration_verification_failure",
        code: "SQLITE_TOOL_HISTORY_MISMATCH",
        message:
          stage === "draft"
            ? "The drafted database's dbmate schema_migrations table does not list exactly the migrations it was built from."
            : "dbmate's schema_migrations table differs from the migrations Rehearsal applied.",
        refused:
          stage === "draft"
            ? "Rehearsal did not write a draft file."
            : "The sandbox was kept for review; reset or discard it before rehearsing again.",
        suggestions: [
          "Check whether a migration changes the schema_migrations table itself; dbmate owns that table.",
        ],
      });

/**
 * Refuse when the tool's history differs from the migrations Rehearsal recorded.
 * `applied` is the journal the result describes; a draft has none, so its caller
 * passes the migrations it was built from.
 */
export const assertSqliteToolHistory = (
  format: SqliteMigrationFormat | null | undefined,
  result: Pick<SqliteWorkerResult, "toolHistory">,
  applied: readonly SqliteHistoryEntry[],
  stage: SqliteToolHistoryStage,
) => {
  if (!format) return;
  const expected = versions(applied);
  const actual = result.toolHistory ?? [];
  if (
    actual.length !== expected.length ||
    actual.some((version, index) => version !== expected[index])
  )
    throw mismatch(stage, expected.length);
};
