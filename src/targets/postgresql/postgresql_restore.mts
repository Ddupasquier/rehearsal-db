/** Stream verified baseline rows through the owned target's selected credential. */
import type { ActiveRuntimeInput } from "../../runtime/lifecycle/lifecycle_engine.mjs";
import { restoreCopyChunks } from "../../runtime/resources/restore_cache.mjs";
import {
  buildRestoreSqlPrefix,
  buildRestoreSqlSuffix,
} from "../../runtime/recovery/restore.mjs";
import { runOwnedRestore } from "../../runtime/recovery/restore_process.mjs";
import { runtimeDockerEnvironment } from "../../runtime/engines/local_docker_context.mjs";
import { getOperationCancellationSignal } from "../../shared/cancellation.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import type { knexRestrictedSqlInvocation } from "../native/knex/knex_restricted_sql.mjs";
import { isolatedWorkerLabel } from "../../runtime/migrations/native/isolated_worker_label.mjs";
import { postgresqlPsqlArguments } from "./postgresql_process.mjs";

/** A Knex restore phase's own role, deadline and remaining-budget check. */
export interface RestrictedPostgresqlRestore {
  readonly invocation: ReturnType<typeof knexRestrictedSqlInvocation>;
  readonly phaseSignal: AbortSignal | undefined;
  readonly assertPhaseBudget: () => unknown;
}

export const restorePostgresqlRows = ({
  input: { baseline, paths, manifest },
  cwd,
  artifactRoot,
  containerName,
  database,
  databaseUser,
  restoreCache,
  restricted,
}: {
  input: ActiveRuntimeInput;
  cwd: string;
  artifactRoot: string;
  containerName: string;
  database: string;
  databaseUser: string;
  restoreCache?: Parameters<typeof restoreCopyChunks>[0]["policy"];
  restricted: RestrictedPostgresqlRestore | null;
}): Promise<void> => {
  const assertPhaseBudget = () => restricted?.assertPhaseBudget();
  assertPhaseBudget();
  const parentSignal = getOperationCancellationSignal();
  const phaseSignal = restricted?.phaseSignal;
  const restore = runOwnedRestore({
    args:
      restricted?.invocation.args ??
      postgresqlPsqlArguments({
        containerName,
        database,
        databaseUser,
        purpose: "restore",
      }),
    cwd,
    environment:
      restricted?.invocation.environment ??
      createCleanProcessEnvironment({ overrides: runtimeDockerEnvironment() }),
    ...(phaseSignal
      ? {
          signal: parentSignal
            ? AbortSignal.any([phaseSignal, parentSignal])
            : phaseSignal,
        }
      : {}),
    input: (signal) =>
      (async function* () {
        yield buildRestoreSqlPrefix();
        const copy = await restoreCopyChunks({
          artifactRoot,
          dataPath: paths.dataPath,
          generationId: baseline.generationId,
          sourceSha256: baseline.files["sanitized-data.ndjson"]!.sha256,
          sanitizationPolicySha256: baseline.sanitizationPolicySha256,
          target: "postgresql",
          ...(restoreCache ? { policy: restoreCache } : {}),
          signal,
        });
        for await (const chunk of copy.chunks) {
          signal.throwIfAborted();
          assertPhaseBudget();
          yield chunk;
        }
        console.log(`COPY encoding cache: ${copy.state}.`);
        assertPhaseBudget();
        yield buildRestoreSqlSuffix({
          manifest,
          tableCounts: baseline.tableCounts,
          restoreSupabaseAuth: false,
          // The restricted role cannot own sequences; it continues identities.
          ...(restricted ? { identityMode: "continue" as const } : {}),
        });
      })(),
  });
  return restricted
    ? restore.catch(() => {
        throw new Error(
          `Restricted ${isolatedWorkerLabel()} restore failed, timed out or was cancelled; private SQL and provider output are withheld.`,
        );
      })
    : restore;
};
