/** Normalize CLI failures and format their human/JSON presentation without writing output. */
import {
  RehearsalError,
  normalizeRehearsalError,
  renderHumanError,
  serializeRehearsalError,
  type RehearsalErrorOverrides,
} from "../../shared/diagnostics.mjs";
import {
  parseMigrationFailureDiagnostic,
  type MigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";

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
  return {
    json,
    text: json
      ? JSON.stringify(serializeRehearsalError(failure, { debug }), null, 2)
      : [
          renderHumanError(failure, {
            debug,
            genericExpected: UNCLASSIFIED_EXPECTATION,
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
