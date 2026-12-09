/** After a failed `run`, say what completed, what failed, what did not run and what remains. */
import {
  applyRuntimePersistence,
  runtimeCompletionAction,
} from "../../runtime/lifecycle/persistence.mjs";
import type { loadRuntimeTopology } from "../../runtime/lifecycle/topology.mjs";
import { isOperationCancelled } from "../../shared/cancellation.mjs";
import {
  getOperationStages,
  type OperationProgressStage,
} from "../../shared/operation_progress.mjs";
import { attachFailureNotes } from "../presentation/failure_output.mjs";
import { formatDuration } from "../presentation/terminal.mjs";

type Topology = Awaited<ReturnType<typeof loadRuntimeTopology>>;
type Phase = OperationProgressStage["phase"];
type ExpectedStage = Readonly<{ phase: Phase; target: string }>;

const LABELS: Partial<Record<Phase, string>> = {
  "dependent-preparation": "preparation command",
  "application-start": "application start",
  "application-proof": "proof",
  "http-proof": "HTTP proofs",
};

const label = ({ phase, target }: { phase: Phase; target: string | null }) =>
  `${LABELS[phase]}${target && target !== "primary" ? ` for ${target}` : ""}`;

/** The stages a `run` performs once its sandbox is ready, in order. */
export const expectedRunStages = (topology: Topology): ExpectedStage[] => {
  const application = topology.primary.config.application;
  return [
    ...topology.dependents
      .filter((target) => target.declaration?.prepareCommand)
      .map((target) => ({
        phase: "dependent-preparation" as const,
        target: target.name,
      })),
    ...(application.readiness
      ? [{ phase: "application-start" as const, target: "primary" }]
      : []),
    ...topology.dependents.map((target) => ({
      phase: "application-proof" as const,
      target: target.name,
    })),
    { phase: "application-proof" as const, target: "primary" },
    ...(application.httpProofs.length
      ? [{ phase: "http-proof" as const, target: "primary" }]
      : []),
  ];
};

export const renderRunFailureNotes = ({
  stages,
  migrations,
  expected,
  mode,
  cleanupFailed,
}: {
  stages: ReturnType<typeof getOperationStages>;
  migrations: readonly Readonly<{ target: string }>[];
  expected: readonly ExpectedStage[];
  mode: Parameters<typeof runtimeCompletionAction>[0];
  cleanupFailed: boolean;
}): string[] => {
  const progress: string[] = [];
  if (stages) {
    const ready = new Set<string>();
    for (const stage of stages.completed) {
      const target = stage.target ?? "primary";
      if (stage.phase === "runtime-lifecycle" && !ready.has(target)) {
        ready.add(target);
        const count = migrations.filter((m) => m.target === target).length;
        progress.push(
          `  ✓ ${target}: baseline restored, ${count} migration${count === 1 ? "" : "s"} applied`,
        );
      } else if (LABELS[stage.phase])
        progress.push(
          `  ✓ ${label(stage)} (${formatDuration(stage.durationMilliseconds)})`,
        );
    }
    const failed = stages.failed;
    if (failed && LABELS[failed.phase])
      progress.push(
        `  ✗ ${label(failed)} after ${formatDuration(failed.durationMilliseconds)}`,
      );
    const reached = new Set(
      [...stages.completed, ...(failed ? [failed] : [])].map(
        (stage) => `${stage.phase}:${stage.target ?? "primary"}`,
      ),
    );
    const notRun = expected
      .filter((stage) => !reached.has(`${stage.phase}:${stage.target}`))
      .map(label);
    if (notRun.length) progress.push(`  – not run: ${notRun.join(", ")}`);
  }
  const action = runtimeCompletionAction(mode);
  const sandbox = cleanupFailed
    ? "Sandbox: Rehearsal could not finish its automatic cleanup. Run `npx @rehearsal-db/core status` to see what is still running."
    : action === null
      ? "Sandbox: still available with the applied migrations. Use it with `npx @rehearsal-db/core open`, check it with `npx @rehearsal-db/core verify`, or stop it with `npx @rehearsal-db/core stop`."
      : action === "stop"
        ? "Sandbox: stopped with its data kept, including the applied migrations (`lifecycle.run` is `stop-after-run`). `npx @rehearsal-db/core open` starts it again; `npx @rehearsal-db/core reset` restores the baseline."
        : "Sandbox: discarded (`lifecycle.run` is `discard-after-run`); the baseline is unchanged.";
  return [...(progress.length ? ["Progress:", ...progress] : []), sandbox];
};

/** Apply `lifecycle.run` and, when the run fails, attach its progress and sandbox notes. */
export const applyRunPersistence = async <Result, StopResult>({
  topology,
  migrations,
  operation,
  stop,
}: {
  topology: Topology;
  migrations: readonly Readonly<{ target: string }>[];
  operation: () => Promise<Result>;
  stop: () => Promise<StopResult>;
}) => {
  const mode = topology.primary.config.lifecycle.run;
  try {
    return await applyRuntimePersistence({ mode, operation, stop });
  } catch (error) {
    if (!isOperationCancelled(error))
      try {
        attachFailureNotes(
          error,
          renderRunFailureNotes({
            stages: getOperationStages(),
            migrations,
            expected: expectedRunStages(topology),
            mode,
            cleanupFailed: error instanceof AggregateError,
          }),
        );
      } catch {
        /* Notes are guidance; they never replace the run's own failure. */
      }
    throw error;
  }
};
