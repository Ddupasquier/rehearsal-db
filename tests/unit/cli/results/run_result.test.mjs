import { describe, expect, it } from "vitest";
import {
  createRunResult,
  parseRunResult,
  renderRunResultLine,
  renderRunResultReport,
} from "../../../../dist/src/cli/results/run_result.mjs";
import { MIGRATION_FAILURE_NO_RETRY_NOTE } from "../../../../dist/src/runtime/migrations/migration_failure.mjs";

const digest = "a".repeat(64);
const base = {
  resultId: "20261205T120000Z-run-0123abcd",
  command: "run",
  outcome: "passed",
  startedAt: "2026-12-05T11:59:58.000Z",
  finishedAt: "2026-12-05T12:00:00.100Z",
  durationMs: 2100,
  runtimeDurationMs: 1500,
  operationId: null,
  targets: ["primary"],
  candidateSha256: digest,
  migrations: [
    {
      target: "primary",
      filename: "20260201000000_add_status.sql",
      sha256: digest,
    },
  ],
  proofs: [
    {
      kind: "application",
      target: "primary",
      command: "npm test",
      outcome: "passed",
      exitCode: 0,
    },
  ],
  failure: null,
};
const saved = {
  location: ".rehearsal/results/20261205T120000Z-run-0123abcd.json",
};
const failure = (overrides = {}) => ({
  category: "migration_verification_failure",
  code: "MANAGER_RUN_FAILED",
  exitCode: 7,
  diagnosticId: "0123456789ab",
  message: "The local Rehearsal run operation did not complete.",
  suggestions: ["Review the concise failure above."],
  migration: null,
  ...overrides,
});

describe("run result one-line outcome", () => {
  it("summarizes passing run, verify and reset in one line", () => {
    expect(renderRunResultLine(base, saved)).toBe(
      "✓ Rehearsed 1 migration · proof passed (npm test) · 2.1s",
    );
    expect(
      renderRunResultLine(
        {
          ...base,
          migrations: [],
          proofs: [
            ...base.proofs,
            {
              ...base.proofs[0],
              kind: "http",
              command: "home",
              exitCode: null,
            },
            { ...base.proofs[0], kind: "preparation", command: "npm run seed" },
          ],
        },
        saved,
      ),
    ).toBe("✓ Rehearsed 0 migrations · 2 proofs passed · 2.1s");
    expect(
      renderRunResultLine(
        { ...base, command: "verify", durationMs: 850 },
        saved,
      ),
    ).toBe("✓ Verification passed · 850ms");
    expect(renderRunResultLine({ ...base, command: "reset" }, saved)).toBe(
      "✓ Baseline restored and verified · 2.1s",
    );
    expect(renderRunResultLine(base, { notSaved: "disk full" })).toBe(
      "✓ Rehearsed 1 migration · proof passed (npm test) · 2.1s · result not saved (disk full)",
    );
  });

  it("names the failed migration, proof or category and where details are", () => {
    const failed = { ...base, outcome: "failed", proofs: [] };
    expect(
      renderRunResultLine(
        {
          ...failed,
          failure: failure({
            migration: {
              filename: "20260201000000_add_status.sql",
              sha256: digest,
            },
          }),
        },
        saved,
      ),
    ).toBe(
      "✗ 20260201000000_add_status.sql failed · details in .rehearsal/results/20261205T120000Z-run-0123abcd.json",
    );
    expect(
      renderRunResultLine(
        {
          ...failed,
          proofs: [{ ...base.proofs[0], outcome: "failed", exitCode: 1 }],
          failure: failure({
            category: "application_proof_failure",
            exitCode: 8,
          }),
        },
        saved,
      ),
    ).toMatch(/^✗ Proof failed \(npm test, exit 1\) · details in /u);
    for (const [code, subject] of [
      ["APPLICATION_READINESS_TIMEOUT", "Application did not become ready"],
      [
        "APPLICATION_EXITED_BEFORE_READY",
        "Application exited before it was ready",
      ],
    ])
      expect(
        renderRunResultLine(
          {
            ...failed,
            failure: failure({
              category: "application_proof_failure",
              code,
              exitCode: 8,
            }),
          },
          saved,
        ),
      ).toBe(
        `✗ ${subject} · details in .rehearsal/results/20261205T120000Z-run-0123abcd.json`,
      );
    expect(
      renderRunResultLine(
        {
          ...failed,
          failure: failure({
            category: "runtime_dependency_failure",
            exitCode: 9,
          }),
        },
        { notSaved: "The run results directory is not private" },
      ),
    ).toBe(
      "✗ Rehearsal run failed (runtime dependency failure) · result not saved (The run results directory is not private)",
    );
    expect(
      renderRunResultLine(
        {
          ...failed,
          outcome: "cancelled",
          failure: failure({ category: "operation_cancelled", exitCode: 130 }),
        },
        saved,
      ),
    ).toMatch(/^✗ Rehearsal run was cancelled · details in /u);
  });
});

describe("run result contract", () => {
  it("builds a closed summary with the line and current version", () => {
    const result = createRunResult(base, saved);
    expect(result).toMatchObject({ schemaVersion: 1, outcome: "passed" });
    expect(result.line).toContain("Rehearsed 1 migration");
    expect(parseRunResult(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });

  it("refuses unknown fields, contradictions and unsafe values", () => {
    const valid = createRunResult(base, saved);
    for (const invalid of [
      { ...valid, rows: [] },
      { ...valid, schemaVersion: 2 },
      { ...valid, failure: failure() },
      { ...valid, outcome: "failed" },
      { ...valid, line: "✓ one\ntwo" },
      { ...valid, resultId: "../escape" },
      { ...valid, resultId: "20261205T120000Z-verify-0123abcd" },
      { ...valid, candidateSha256: "not-a-digest" },
      { ...valid, migrations: [{ ...base.migrations[0], rows: 1 }] },
      {
        ...valid,
        outcome: "failed",
        failure: failure({ exitCode: 9 }),
      },
    ])
      expect(() => parseRunResult(invalid)).toThrow(/run result is invalid/u);
  });

  it("renders the saved report, and explains when no result exists", () => {
    expect(renderRunResultReport({ path: null, result: null })).toContain(
      "No saved Rehearsal result yet",
    );
    const report = renderRunResultReport({
      path: saved.location,
      result: createRunResult(
        {
          ...base,
          outcome: "failed",
          proofs: [{ ...base.proofs[0], outcome: "failed", exitCode: 1 }],
          failure: failure({
            category: "application_proof_failure",
            code: "PROJECT_COMMAND_FAILED",
            exitCode: 8,
          }),
        },
        saved,
      ),
    });
    expect(report.split("\n")).toEqual([
      "LAST REHEARSAL RESULT — READ ONLY",
      `✗ Proof failed (npm test, exit 1) · details in ${saved.location}`,
      "Command: run · finished 2026-12-05T12:00:00.100Z",
      "Migrations: 20260201000000_add_status.sql",
      "Proof failed: npm test (exit 1)",
      "Failure: PROJECT_COMMAND_FAILED (application proof failure) · diagnostic 0123456789ab",
      "The local Rehearsal run operation did not complete.",
      "Try: Review the concise failure above.",
      `Saved: ${saved.location}`,
    ]);
  });

  it("keeps the failed file's target, position and location, and reads older results", () => {
    const migration = {
      target: "primary",
      filename: "20260201000000_add_status.sql",
      sha256: digest,
      position: 1,
      statement: 3,
      line: null,
    };
    const result = createRunResult(
      {
        ...base,
        outcome: "failed",
        proofs: [],
        failure: failure({
          category: "migration_candidate_failure",
          exitCode: 6,
          migration,
        }),
      },
      saved,
    );
    expect(result.failure.migration).toEqual(migration);
    const noted = renderRunResultReport({
      path: null,
      result: createRunResult(
        {
          ...result,
          failure: {
            ...result.failure,
            suggestions: [
              "Backfill the rows.",
              MIGRATION_FAILURE_NO_RETRY_NOTE,
            ],
          },
        },
        saved,
      ),
    }).split("\n");
    expect(noted).toContain("Try: Backfill the rows.");
    expect(noted).toContain(`Note: ${MIGRATION_FAILURE_NO_RETRY_NOTE}`);
    expect(noted).not.toContain(`Try: ${MIGRATION_FAILURE_NO_RETRY_NOTE}`);
    expect(result.line).toBe(
      `✗ 20260201000000_add_status.sql failed · details in ${saved.location}`,
    );
    expect(parseRunResult(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(
      renderRunResultReport({ path: saved.location, result }).split("\n"),
    ).toContain(
      "Failed migration: 20260201000000_add_status.sql at statement 3 (migration 1 of 1 for primary)",
    );
    const older = parseRunResult({
      ...result,
      failure: {
        ...result.failure,
        migration: { filename: migration.filename, sha256: digest },
      },
    });
    expect(older.failure.migration).toEqual({
      filename: migration.filename,
      sha256: digest,
    });
    expect(
      renderRunResultReport({ path: null, result: older }).split("\n"),
    ).toContain("Failed migration: 20260201000000_add_status.sql");
    for (const invalid of [
      { ...migration, position: 0 },
      { ...migration, statement: "3" },
      { ...migration, line: 1.5 },
      { ...migration, sql: "PRIVATE_SQL_CANARY" },
      { ...migration, target: "" },
      { filename: migration.filename, sha256: digest, target: "primary" },
    ])
      expect(() =>
        parseRunResult({
          ...result,
          failure: { ...result.failure, migration: invalid },
        }),
      ).toThrow(/run result is invalid/u);
  });
});
