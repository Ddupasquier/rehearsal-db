import { describe, expect, it } from "vitest";
import {
  migrationTimeBudgetSeconds,
  parseMigrationTimeout,
  readMigrationTimeBudgetStop,
  renderMigrationTimeBudgetStop,
} from "../../../../dist/src/runtime/migrations/migration_time_budget.mjs";
import {
  readMigrationLocationFrame,
  renderMigrationLocationFrame,
} from "../../../../dist/src/runtime/migrations/migration_failure_location.mjs";
import { readManagerMigrationFailure } from "../../../../dist/src/runtime/migrations/migration_failure.mjs";
import { normalizeRehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";
import { classifyManagerFailure } from "../../../../dist/src/cli/runtime/manager_failure.mjs";
import { summarizeRuntimeManagerFailure } from "../../../../dist/src/cli/runtime/runtime_failure_summary.mjs";

const slow = "20261228000000_backfill_totals.sql";
const frame = renderMigrationLocationFrame({
  schemaVersion: 1,
  filename: slow,
  statement: null,
  line: null,
});

describe("a migration stopped at its time budget", () => {
  it.each(["PostgreSQL", "MySQL", "MariaDB"])(
    "is one fixed line every reader of a %s manager's output recognizes",
    (engine) => {
      for (const [kind, category] of [
        ["candidate", "migration_candidate_failure"],
        ["baseline", "baseline_invalid"],
      ]) {
        const line = renderMigrationTimeBudgetStop({
          kind,
          engine,
          budgetMilliseconds: 120_000,
        });
        expect(line).toBe(
          `The ${kind === "candidate" ? "confirmed candidate" : "baseline"} ${engine} migration ran past its 120-second budget and was stopped. SQL and provider output are withheld.`,
        );
        const output = `Error: ${line}\n${frame}`;
        expect(readMigrationTimeBudgetStop(output)).toEqual({
          kind,
          engine,
          seconds: 120,
        });
        expect(readMigrationLocationFrame(output)?.filename).toBe(slow);
        // The database reported nothing, so there is no SQLSTATE diagnostic to read.
        expect(readManagerMigrationFailure(output)).toBeUndefined();
        expect(normalizeRehearsalError(new Error(line)).category).toBe(
          category,
        );
        expect(summarizeRuntimeManagerFailure(output)).toBe(`Error: ${line}`);
        // Whatever the action and whatever the words would otherwise suggest.
        for (const action of ["run", "migrate", "reset", "start"])
          expect(
            classifyManagerFailure({
              action,
              output: `Error: ${line}`,
              inferredCategory: "runtime_dependency_failure",
            }),
          ).toBe(category);
      }
    },
  );

  it("rounds a budget up to whole seconds and refuses one it cannot name", () => {
    expect(migrationTimeBudgetSeconds(120_000)).toBe(120);
    expect(migrationTimeBudgetSeconds(1)).toBe(1);
    expect(migrationTimeBudgetSeconds(1_500)).toBe(2);
    for (const invalid of [0, -1, Number.NaN, Infinity, 86_400_001])
      expect(() => migrationTimeBudgetSeconds(invalid)).toThrow(
        "Invalid migration time budget.",
      );
  });

  it("reads only its own line", () => {
    const line = renderMigrationTimeBudgetStop({
      kind: "candidate",
      engine: "MySQL",
      budgetMilliseconds: 120_000,
    });
    for (const other of [
      "The confirmed candidate MySQL migration failed (exit 1; stderr 95 bytes). SQL and provider output are withheld.",
      "The local database command transport failed or was interrupted. Runtime state is unconfirmed; preserve its resources and recovery files before retrying. Provider output and command arguments are withheld.",
      line.replace("MySQL", "Supabase"),
      line.replace("120-second", "0-second"),
      line.replace("120-second", "100000-second"),
      `${line} PRIVATE_SQL_CANARY`,
      `-- ${line}`,
    ])
      expect(readMigrationTimeBudgetStop(other)).toBeUndefined();
    expect(
      readMigrationTimeBudgetStop(`${"x".repeat(128 * 1024)}\n${line}`),
    ).toBeUndefined();
  });

  it("keeps the failure context to a closed shape", () => {
    expect(
      parseMigrationTimeout({ schemaVersion: 1, budgetSeconds: 120 }),
    ).toEqual({ schemaVersion: 1, budgetSeconds: 120 });
    for (const invalid of [
      null,
      [],
      { schemaVersion: 2, budgetSeconds: 120 },
      { schemaVersion: 1, budgetSeconds: 0 },
      { schemaVersion: 1, budgetSeconds: 1.5 },
      { schemaVersion: 1, budgetSeconds: "120" },
      { schemaVersion: 1, budgetSeconds: 120, sql: "PRIVATE_SQL_CANARY" },
    ])
      expect(() => parseMigrationTimeout(invalid)).toThrow(
        "Invalid migration timeout.",
      );
  });
});
