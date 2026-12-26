/** Name a failed Knex or TypeORM migration by its phase, as the other native tools are named. */
import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import {
  preserveKnexFailure,
  readKnexFailure,
} from "../../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import {
  isNativeMigrationPhase,
  nativeMigrationFailureMessage,
  type NativeMigrationPhase,
} from "../native_migration_process.mjs";

/**
 * The worker ran the migrations and reported that they failed, and every cleanup
 * around it was confirmed: the migration itself failed. Any other worker failure, or a
 * cleanup Rehearsal could not confirm, keeps its own message. The closed failure
 * evidence is carried over unchanged.
 */
export const knexMigrationFailure = (
  error: unknown,
  phase: NativeMigrationPhase,
): unknown => {
  const diagnostic = readKnexFailure(error);
  return !(error instanceof AggregateError) &&
    diagnostic?.primary.stage === "worker-result-nonzero" &&
    diagnostic.cleanup === null
    ? preserveKnexFailure(
        error,
        new Error(
          nativeMigrationFailureMessage(
            phase,
            isolatedWorkerLabel() === "TypeORM"
              ? "TypeORM migration:run"
              : "Knex migrate",
            1,
          ),
        ),
      )
    : error;
};

/**
 * Run a Knex deploy together with the restricted role that holds it, then name a
 * failed migration by its phase. Wrap the whole role scope: a role cleanup that fails
 * afterwards wraps the failure, and is never reported as a plain migration failure.
 */
export const withKnexMigrationPhase = async <T,>(
  phase: NativeMigrationPhase,
  task: () => Promise<T>,
): Promise<T> => {
  if (!isNativeMigrationPhase(phase))
    throw new Error(
      "Native migration execution requires its baseline or candidate phase; no native migration command was started.",
    );
  try {
    return await task();
  } catch (error) {
    throw knexMigrationFailure(error, phase);
  }
};
