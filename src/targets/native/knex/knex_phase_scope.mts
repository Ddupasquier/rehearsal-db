/**
 * Purpose: The one restricted phase the process is inside: its credential, deadline
 * and cancellation signal. The PostgreSQL role and the MySQL account each bind it
 * around their work; restricted SQL and the isolated worker read it, so neither can
 * run outside a phase or past its deadline.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import {
  markKnexFailure,
  type KnexFailureStage,
} from "../../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { throwIfOperationCancelled } from "../../../shared/cancellation.mjs";
import type { KnexSqlPhase } from "./knex_role_receipt.mjs";
import type { KnexSqlCredentials } from "./knex_restricted_sql.mjs";

export interface KnexPhaseScope {
  phase: KnexSqlPhase;
  projectId: string;
  database: string;
  runtimeWorkdir: string;
  identity: string;
  generationId?: string;
  credentials: KnexSqlCredentials;
  signal: AbortSignal;
  deadlineSignal: AbortSignal;
  deadline: number;
  checkpoint: KnexFailureStage;
}

const phases = new AsyncLocalStorage<KnexPhaseScope>();

export const activeKnexPhaseScope = (): KnexPhaseScope | undefined =>
  phases.getStore();
export const runKnexPhaseScope = <T,>(
  scope: KnexPhaseScope,
  work: () => T,
): T => phases.run(scope, work);

export const currentKnexFailurePhase = () =>
  phases.getStore()?.phase ?? "unknown";
export const currentKnexSqlSignal = (): AbortSignal | undefined =>
  phases.getStore()?.signal;
export const currentKnexSqlRemainingMs = (stage?: KnexFailureStage): number => {
  const scope = phases.getStore();
  if (!scope)
    throw new Error(`Restricted ${isolatedWorkerLabel()} phase required.`);
  const checkpoint = stage ?? scope.checkpoint;
  throwIfOperationCancelled();
  try {
    scope.signal.throwIfAborted();
  } catch (error) {
    throw markKnexFailure(error, {
      phase: scope.phase,
      stage: checkpoint,
      reason:
        scope.deadlineSignal.aborted &&
        scope.signal.reason === scope.deadlineSignal.reason
          ? "deadline"
          : "unclassified",
    });
  }
  const remaining = scope.deadline - performance.now();
  if (remaining <= 0)
    throw markKnexFailure(
      new Error(
        `Restricted ${isolatedWorkerLabel()} phase deadline expired; dispatch is refused.`,
      ),
      { phase: scope.phase, stage: checkpoint, reason: "deadline" },
    );
  return Math.ceil(remaining);
};
export const currentKnexSqlCredentials = (): KnexSqlCredentials => {
  const current = phases.getStore();
  if (!current)
    throw new Error(
      `Restricted ${isolatedWorkerLabel()} phase authentication is required; administrator fallback is refused.`,
    );
  throwIfOperationCancelled();
  currentKnexSqlRemainingMs(
    current.phase === "application" ? "application-credential" : undefined,
  );
  return current.credentials;
};
