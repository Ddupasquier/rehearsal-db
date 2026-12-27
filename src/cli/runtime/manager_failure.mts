/** Classify a failed runtime manager and name the migration it stopped on. */
import { attachDatabaseError } from "../results/database_error.mjs";
import type { RehearsalErrorCategory } from "../../shared/diagnostics.mjs";
import {
  readManagerMigrationFailure,
  type MigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";
import {
  PROVIDER_ERROR_DETAIL_VARIABLE,
  describeMigrationFailurePoint,
  readMigrationLocationFrame,
  readMigrationProviderErrorFrame,
  type MigrationProviderError,
} from "../../runtime/migrations/migration_failure_location.mjs";
import type { RuntimeAction } from "./runtime_stack_runner.mjs";

const RUNTIME_STARTUP_FAILURE_PATTERN =
  /container\b.*\b(?:is not ready|starting|unhealthy)|health(?:check)?\b.*\b(?:failed|starting|unhealthy)|out of memory|\boom\b|no space left|resource temporarily unavailable/iu;

export const classifyManagerFailure = ({
  action,
  output,
  inferredCategory,
}: {
  action: RuntimeAction;
  output: string;
  inferredCategory: RehearsalErrorCategory;
}): RehearsalErrorCategory => {
  if (
    /^(?:Error:\s*)?The baseline (?:PostgreSQL|Supabase|MySQL|MariaDB|native) migration failed \(/mu.test(
      output,
    )
  )
    return "baseline_invalid";
  if (
    /^(?:Error:\s*)?The confirmed candidate (?:PostgreSQL|Supabase|MySQL|MariaDB|native) migration failed \(/mu.test(
      output,
    )
  )
    return "migration_candidate_failure";
  if (
    RUNTIME_STARTUP_FAILURE_PATTERN.test(output) ||
    /(?:PostgreSQL|Supabase) startup failed \(/u.test(output) ||
    /^Error:\s*supabase start(?:\s|$)/imu.test(output)
  ) {
    return "runtime_dependency_failure";
  }
  if (
    action === "migrate" ||
    (action === "run" &&
      /migrateRuntime|candidate migration|migration up/iu.test(output))
  ) {
    return "migration_candidate_failure";
  }
  return inferredCategory;
};

/** One target's confirmed files, in the order the run applies them. */
export type ConfirmedMigrations = readonly Readonly<{
  filename: string;
  sha256: string;
}>[];

/** The failed file as the CLI reports it; `position` and `count` are within its target. */
export interface FailedMigration {
  readonly target: string;
  readonly filename: string;
  readonly sha256: string | null;
  readonly position: number | null;
  readonly count: number | null;
  readonly statement: number | null;
  readonly line: number | null;
}

export interface ManagerMigrationDetail {
  readonly failedMigration?: FailedMigration;
  /** Replaces "The local Rehearsal … operation did not complete." */
  readonly lead?: string;
  readonly suggestion?: string;
  /** Printed only with `--debug`, as part of the cause. */
  readonly debugLines: readonly string[];
  /** Never printed without `--debug`; saved privately for `result explain`. */
  readonly providerError?: MigrationProviderError;
}

/**
 * The manager always reports the provider's first error line in its own frame. The CLI
 * prints it only with `--debug` and otherwise keeps it privately beside the saved result.
 */
export const managerProviderErrorEnvironment = (): NodeJS.ProcessEnv => ({
  [PROVIDER_ERROR_DETAIL_VARIABLE]: "1",
});

export const readManagerMigrationDetail = ({
  output,
  action,
  category,
  target,
  candidates,
  diagnostic,
  debug,
}: {
  output: string;
  action: string;
  category: RehearsalErrorCategory;
  target: string;
  candidates: ConfirmedMigrations | undefined;
  diagnostic: MigrationFailureDiagnostic;
  debug: boolean;
}): ManagerMigrationDetail => {
  const providerError = readMigrationProviderErrorFrame(output);
  const debugLines =
    providerError && debug
      ? [
          `Provider error (shown for --debug): ${providerError.message}`,
          ...(providerError.token === null
            ? []
            : [`Token at the error position: ${providerError.token}`]),
        ]
      : [];
  const location = readMigrationLocationFrame(output);
  if (!location)
    return { debugLines, ...(providerError ? { providerError } : {}) };
  const baseline = category === "baseline_invalid";
  const index = baseline
    ? -1
    : (candidates ?? []).findIndex(
        ({ filename }) => filename === location.filename,
      );
  const confirmed = index >= 0 ? candidates![index] : undefined;
  // The manager's fixed header names the engine; MariaDB shares MySQL's diagnostic.
  const engine =
    /The (?:confirmed candidate|baseline) (MySQL|MariaDB) migration failed \(/u.exec(
      output,
    )?.[1] ?? "MySQL";
  const point = describeMigrationFailurePoint(location);
  const at = point === null ? "" : ` at ${point}`;
  return {
    failedMigration: {
      target,
      filename: location.filename,
      sha256:
        confirmed?.sha256 ??
        (diagnostic.source?.filename === location.filename
          ? diagnostic.source.sha256
          : null),
      position: confirmed ? index + 1 : null,
      count: confirmed ? candidates!.length : null,
      statement: location.statement,
      line: location.line,
    },
    lead: `${location.filename} failed${at} (${
      baseline
        ? "baseline"
        : confirmed
          ? `migration ${index + 1} of ${candidates!.length}`
          : "candidate"
    } for ${target}).`,
    ...(baseline
      ? {}
      : {
          // MySQL and MariaDB commit DDL statement by statement, so the sandbox keeps part of the file.
          suggestion:
            diagnostic.provider !== "mysql"
              ? `Fix ${location.filename}${at}, review the new candidate set with rehearsal candidates, then run rehearsal ${action} again.`
              : action === "run"
                ? `Fix ${location.filename}${at}, review the new candidate set with rehearsal candidates, then run rehearsal run again. ${engine} kept the statements that ran before the error; the next run recreates the sandbox from the baseline.`
                : `Fix ${location.filename}${at}, then run rehearsal reset: ${engine} kept the statements that ran before the error, and the sandbox refuses further migrations until it is recreated. Review the new candidate set with rehearsal candidates, then run rehearsal ${action} again.`,
        }),
    debugLines,
    ...(providerError ? { providerError } : {}),
  };
};

/**
 * What a provider migration failure adds to the manager's error; nothing for other failures.
 * Its suggestions replace the general doctor and `--debug` advice, which does not lead to the file.
 */
export const managerMigrationFailure = ({
  output,
  action,
  category,
  target,
  candidates,
  debug,
}: Omit<Parameters<typeof readManagerMigrationDetail>[0], "diagnostic">):
  | {
      readonly message: string;
      readonly context: Readonly<{
        migrationFailure: MigrationFailureDiagnostic;
        failedMigration?: FailedMigration;
      }>;
      readonly suggestions: readonly string[];
      readonly debugLines: readonly string[];
    }
  | undefined => {
  const diagnostic = readManagerMigrationFailure(output);
  if (!diagnostic) return undefined;
  const detail = readManagerMigrationDetail({
    output,
    action,
    category,
    target,
    candidates,
    diagnostic,
    debug,
  });
  // Kept with the diagnostic, outside the failure's printed and serialized fields.
  if (detail.providerError)
    attachDatabaseError(diagnostic, {
      message: detail.providerError.message,
      token: detail.providerError.token,
    });
  return {
    message: `${detail.lead ?? `The local Rehearsal ${action} operation did not complete.`} ${diagnostic.summary}`,
    context: {
      migrationFailure: diagnostic,
      ...(detail.failedMigration
        ? { failedMigration: detail.failedMigration }
        : {}),
    },
    suggestions: [
      ...(detail.suggestion ? [detail.suggestion] : []),
      ...diagnostic.suggestions,
      ...(debug
        ? []
        : [
            "Run again with --debug to see the database's first error line. The SQL stays withheld apart from the token at the error position.",
          ]),
    ],
    debugLines: detail.debugLines,
  };
};
