/** Normalize CLI failures and format their human/JSON presentation without writing output. */
import {
  RehearsalError,
  normalizeRehearsalError,
  renderHumanError,
  serializeRehearsalError,
  type RehearsalErrorOverrides,
} from "../../shared/diagnostics.mjs";
import {
  MIGRATION_FAILURE_NO_RETRY_NOTE,
  parseMigrationFailureDiagnostic,
  type MigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";
import { parseMigrationTimeout } from "../../runtime/migrations/migration_time_budget.mjs";

const aggregateMigrationFailure = (
  error: AggregateError,
):
  | Readonly<{
      migrationFailure: MigrationFailureDiagnostic;
      failedMigration?: object;
    }>
  | undefined => {
  try {
    let original: unknown = error;
    for (let depth = 0; depth <= 4; depth += 1) {
      if (original instanceof AggregateError) {
        if (depth === 4 || !Array.isArray(original.errors)) return undefined;
        original = original.errors[0];
        continue;
      }
      if (
        original instanceof RehearsalError &&
        original.category !== "operation_cancelled" &&
        original.context !== null &&
        typeof original.context === "object" &&
        !Array.isArray(original.context) &&
        "migrationFailure" in original.context
      ) {
        const { failedMigration } = original.context as {
          failedMigration?: unknown;
        };
        return {
          migrationFailure: parseMigrationFailureDiagnostic(
            original.context.migrationFailure,
          ),
          // The CLI's own attribution; the saved result validates it again.
          ...(failedMigration !== null && typeof failedMigration === "object"
            ? { failedMigration }
            : {}),
        };
      }
      return undefined;
    }
  } catch {
    /* Untrusted metadata is not evidence; retain the aggregate's existing failure. */
  }
  return undefined;
};

export const normalizeCliFailure = (
  error: unknown,
  overrides: RehearsalErrorOverrides = {},
): RehearsalError => {
  const failure = normalizeRehearsalError(error, overrides);
  if (!(error instanceof AggregateError)) return failure;
  const migration = aggregateMigrationFailure(error);
  if (migration === undefined) return failure;
  // Keep outer category/exit and cleanup warning. Project no original/sibling text.
  return new RehearsalError({
    category: failure.category,
    code: failure.code,
    message: failure.message,
    expected: failure.expected,
    actual: failure.actual,
    context: migration,
    ...(failure.refused === undefined ? {} : { refused: failure.refused }),
    suggestions: [
      ...migration.migrationFailure.suggestions,
      ...failure.suggestions,
    ],
    cause: failure.cause,
  });
};

const outcomeLines = new WeakMap<object, string>();

/** Attach the final one-line outcome that human failure output prints last. */
export const attachFailureOutcomeLine = (
  error: unknown,
  line: string,
): void => {
  if (error !== null && typeof error === "object")
    outcomeLines.set(error, line);
};

const failureNotes = new WeakMap<object, readonly string[]>();

/** Add human-only lines printed after the failure and before its outcome line; groups keep their order. */
export const attachFailureNotes = (
  error: unknown,
  lines: readonly string[],
): void => {
  if (error === null || typeof error !== "object" || lines.length === 0) return;
  const existing = failureNotes.get(error);
  failureNotes.set(error, existing ? [...existing, "", ...lines] : [...lines]);
};

const UNCLASSIFIED_EXPECTATION =
  "a safe, versioned, local-only Rehearsal operation";

/**
 * The terminal view of a migration stopped at its time budget. The first line names the
 * file and the budget, and the database reported nothing, so Actual says only that, then
 * any cleanup warning the summary kept, and the raw context is left out. JSON, the saved
 * result and the diagnostic ID are unchanged.
 */
const humanMigrationTimeout = (
  failure: RehearsalError,
): { failure: RehearsalError; notes: readonly string[] } | undefined => {
  const { context } = failure;
  if (
    context === null ||
    typeof context !== "object" ||
    Array.isArray(context) ||
    !("migrationTimeout" in context)
  )
    return undefined;
  try {
    parseMigrationTimeout(context.migrationTimeout);
  } catch {
    return undefined;
  }
  return {
    failure: new RehearsalError({
      category: failure.category,
      code: failure.code,
      message: failure.message,
      expected: failure.expected,
      actual: [
        "The file was still running when its time budget ended, so the database reported no error. The SQL and the database's own output are withheld.",
        // The summary's first line is the manager's own; a warning may follow it.
        ...(typeof failure.actual === "string"
          ? failure.actual.split("\n").slice(1)
          : []),
      ].join("\n"),
      ...(failure.refused === undefined ? {} : { refused: failure.refused }),
      suggestions: failure.suggestions,
      cause: failure.cause,
    }),
    notes: [],
  };
};

/**
 * The terminal view of a database migration failure. The first line already names the
 * file and the cause, so Actual keeps only the database's code (and the cause when the
 * first line lacks it), and the encoded input frame, process byte counts and raw
 * context are left out. JSON, the saved result and the diagnostic ID are unchanged.
 */
const humanMigrationFailure = (
  failure: RehearsalError,
): { failure: RehearsalError; notes: readonly string[] } | undefined => {
  const { context } = failure;
  if (
    context === null ||
    typeof context !== "object" ||
    Array.isArray(context) ||
    !("migrationFailure" in context)
  )
    return humanMigrationTimeout(failure);
  let diagnostic: MigrationFailureDiagnostic;
  try {
    diagnostic = parseMigrationFailureDiagnostic(context.migrationFailure);
  } catch {
    return undefined;
  }
  const code = diagnostic.sqlState
    ? `The database reported SQLSTATE ${diagnostic.sqlState}.`
    : diagnostic.evidence === "ambiguous"
      ? "The database reported more than one error code."
      : "The database's error code could not be read.";
  const suggestions = failure.suggestions.filter(
    (suggestion) => suggestion !== MIGRATION_FAILURE_NO_RETRY_NOTE,
  );
  return {
    failure: new RehearsalError({
      category: failure.category,
      code: failure.code,
      message: failure.message,
      expected: failure.expected,
      actual: [
        code,
        ...(failure.message.includes(diagnostic.summary)
          ? []
          : [diagnostic.summary]),
        "The SQL and the database's own output are withheld.",
      ].join(" "),
      ...(failure.refused === undefined ? {} : { refused: failure.refused }),
      suggestions,
      cause: failure.cause,
    }),
    notes:
      suggestions.length === failure.suggestions.length
        ? []
        : [MIGRATION_FAILURE_NO_RETRY_NOTE],
  };
};

/** The exact failure the CLI reports, so saved results match terminal and JSON output. */
export const normalizeReportedCliFailure = (error: unknown): RehearsalError =>
  normalizeCliFailure(error, {
    expected: UNCLASSIFIED_EXPECTATION,
    actual: error instanceof Error ? error.message : String(error),
    refused: "No further Rehearsal action was performed.",
    suggestions: ["Run rehearsal doctor for actionable readiness checks."],
  });

export const renderCliFailureOutput = (
  error: unknown,
  argv: readonly string[],
): Readonly<{ json: boolean; text: string; exitCode: number }> => {
  const failure = normalizeReportedCliFailure(error);
  const json = argv.includes("--json");
  const debug = argv.includes("--debug");
  // --debug keeps the complete fields for diagnosis.
  const human = json || debug ? undefined : humanMigrationFailure(failure);
  return {
    json,
    text: json
      ? JSON.stringify(serializeRehearsalError(failure, { debug }), null, 2)
      : [
          renderHumanError(human?.failure ?? failure, {
            debug,
            genericExpected: UNCLASSIFIED_EXPECTATION,
            notes: human?.notes ?? [],
          }),
          ...(error !== null &&
          typeof error === "object" &&
          failureNotes.has(error)
            ? ["", ...failureNotes.get(error)!]
            : []),
          ...(error !== null &&
          typeof error === "object" &&
          outcomeLines.has(error)
            ? ["", outcomeLines.get(error)!]
            : []),
        ].join("\n"),
    exitCode: failure.exitCode,
  };
};
