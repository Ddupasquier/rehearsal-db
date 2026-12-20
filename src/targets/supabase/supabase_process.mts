/** Run one Supabase migration process owned by Rehearsal. */

import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
} from "../../shared/cancellation.mjs";
import { runOwnedProcess } from "../../shared/owned_process.mjs";
import {
  createCleanProcessEnvironment,
  type ProcessEnvironment,
} from "../../shared/process_environment.mjs";
import { runtimeDockerEnvironment } from "../../runtime/engines/local_docker_context.mjs";
import {
  diagnoseMigrationFailure,
  renderMigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";
import {
  migrationFailureFrames,
  providerErrorDetailRequested,
  readProviderError,
  readSupabaseFailureLocation,
} from "../../runtime/migrations/migration_failure_location.mjs";

export const runOwnedSupabaseMigration = async ({
  environment,
  repositoryRoot,
  runtimeWorkdir,
  filenames = [],
  providerErrorDetail = providerErrorDetailRequested(),
  runProcessImplementation = runOwnedProcess,
}: {
  environment: ProcessEnvironment;
  repositoryRoot: string;
  runtimeWorkdir: string;
  /** The confirmed files this run applies; only these can be named as the failed file. */
  filenames?: readonly string[];
  /** Report the provider's first error line in its frame; off unless the CLI asked. */
  providerErrorDetail?: boolean;
  runProcessImplementation?: typeof runOwnedProcess;
}): Promise<void> => {
  const cancellationSignal = getOperationCancellationSignal();
  const result = await runProcessImplementation({
    command: "supabase",
    args: ["migration", "up", "--local", "--workdir", runtimeWorkdir],
    cwd: repositoryRoot,
    env: createCleanProcessEnvironment({
      overrides: { ...environment, ...runtimeDockerEnvironment() },
    }),
    stdin: "ignore",
    ...(cancellationSignal ? { signal: cancellationSignal } : {}),
  });
  throwIfOperationCancelled();
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      [
        `The confirmed candidate Supabase migration failed (exit ${Number.isInteger(result.status) ? result.status : "unknown"}; stderr ${result.stderrByteCount} bytes). SQL and provider output are withheld.`,
        renderMigrationFailureDiagnostic(
          diagnoseMigrationFailure({
            provider: "supabase",
            stderr: result.stderr,
          }),
        ),
        ...migrationFailureFrames({
          location: readSupabaseFailureLocation({
            stderr: result.stderr,
            filenames,
          }),
          providerError: providerErrorDetail
            ? readProviderError({ provider: "supabase", stderr: result.stderr })
            : undefined,
        }),
      ].join("\n"),
    );
  }
};
