/** Save each run, verify and reset outcome and end its human output with one line. */
import { performance } from "node:perf_hooks";
import type { CommandContext, CommandResult } from "../command_contract.mjs";
import {
  attachFailureOutcomeLine,
  normalizeReportedCliFailure,
} from "../presentation/failure_output.mjs";
import {
  createRunResult,
  isRunResultCommand,
  type RunResultInput,
  type RunResultMigration,
  type RunResultProof,
} from "../results/run_result.mjs";
import {
  createRunResultId,
  projectRelativePath,
  runResultPath,
  writeRunResult,
} from "../results/run_result_storage.mjs";
import { loadRuntimeTopology } from "../../runtime/lifecycle/topology.mjs";
import { isOperationCancelled } from "../../shared/cancellation.mjs";
import { redactDiagnosticValue } from "../../shared/diagnostics.mjs";
import { getOwnedOperationProgressId } from "../../shared/operation_progress.mjs";

type Topology = Awaited<ReturnType<typeof loadRuntimeTopology>>;
export type RecordRuntimeResult = (
  context: CommandContext,
  execute: (markStarted: () => void) => Promise<CommandResult>,
) => Promise<CommandResult>;

interface CandidateSet {
  readonly candidateSha256: string;
  readonly migrations: readonly RunResultMigration[];
}
interface ActionData {
  readonly runtime?: { readonly durationMs?: number };
  readonly durationMs?: number;
  readonly preparations?: readonly { target: string; command: string }[];
  readonly dependentProofs?: readonly { target: string; command: string }[];
  readonly applicationProof?: { readonly command: string };
  readonly httpProofResults?: readonly { name: string }[];
}

const bounded = (value: string, maximum = 1024): string =>
  String(redactDiagnosticValue(value)).slice(0, maximum);

const passedProofs = (data: ActionData): RunResultProof[] => [
  ...(data.preparations ?? []).map(({ target, command }) => ({
    kind: "preparation" as const,
    target,
    command,
    outcome: "passed" as const,
    exitCode: 0,
  })),
  ...(data.dependentProofs ?? []).map(({ target, command }) => ({
    kind: "dependent" as const,
    target,
    command,
    outcome: "passed" as const,
    exitCode: 0,
  })),
  ...(data.applicationProof
    ? [
        {
          kind: "application" as const,
          target: "primary",
          command: data.applicationProof.command,
          outcome: "passed" as const,
          exitCode: 0,
        },
      ]
    : []),
  ...(data.httpProofResults ?? []).map(({ name }) => ({
    kind: "http" as const,
    target: "primary",
    command: name,
    outcome: "passed" as const,
    exitCode: null,
  })),
];

/** A failed project command reports its own closed proof identity and exit code. */
const failedProof = (context: unknown): RunResultProof[] => {
  const proof =
    context !== null && typeof context === "object" && "proof" in context
      ? (context.proof as Record<string, unknown>)
      : null;
  if (
    !proof ||
    !["preparation", "dependent", "application"].includes(String(proof.kind)) ||
    typeof proof.target !== "string" ||
    typeof proof.command !== "string"
  )
    return [];
  return [
    {
      kind: proof.kind as RunResultProof["kind"],
      target: proof.target,
      command: bounded(proof.command),
      outcome: "failed",
      exitCode: Number.isSafeInteger(proof.exitCode)
        ? (proof.exitCode as number)
        : null,
    },
  ];
};

const failedMigration = (context: unknown) => {
  // PostgreSQL and Supabase report `migrationFailure.source`; SQLite reports `migration`.
  const source =
    context !== null && typeof context === "object"
      ? "migrationFailure" in context
        ? (context.migrationFailure as { source?: unknown }).source
        : "migration" in context
          ? context.migration
          : undefined
      : undefined;
  return source !== null &&
    typeof source === "object" &&
    "filename" in source &&
    "sha256" in source
    ? { filename: String(source.filename), sha256: String(source.sha256) }
    : null;
};

export const createRuntimeResultRecorder = ({
  loadTopology = loadRuntimeTopology,
  save = writeRunResult,
  now = () => new Date(),
}: {
  loadTopology?: typeof loadRuntimeTopology;
  save?: typeof writeRunResult;
  now?: () => Date;
} = {}): RecordRuntimeResult => {
  return async (context, execute) => {
    const { command, planOptions, state } = context;
    if (!isRunResultCommand(command)) return execute(() => undefined);
    let started: { at: Date; ms: number } | null = null;
    const record = async (
      outcome: Pick<RunResultInput, "outcome" | "proofs" | "failure"> & {
        runtimeDurationMs: number | null;
      },
    ): Promise<{ line: string; notSaved: string | null }> => {
      const finishedAt = now();
      const candidates =
        command === "run"
          ? (state.candidateSet as CandidateSet | undefined)
          : undefined;
      let topology: Topology | undefined;
      const input = (targets: readonly string[]): RunResultInput => ({
        resultId: createRunResultId({ command, finishedAt }),
        command,
        ...outcome,
        startedAt: started!.at.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs: Math.max(0, Math.round(performance.now() - started!.ms)),
        runtimeDurationMs:
          outcome.runtimeDurationMs === null
            ? null
            : Math.max(0, Math.round(outcome.runtimeDurationMs)),
        operationId: getOwnedOperationProgressId(),
        targets,
        candidateSha256: candidates?.candidateSha256 ?? null,
        migrations: candidates?.migrations ?? [],
      });
      try {
        topology =
          (state.runtimeTopology as Topology | undefined) ??
          (await loadTopology(planOptions));
        const artifactDirectory = topology.primary.paths.artifactDirectory;
        const values = input(topology.targets.map(({ name }) => name));
        const path = runResultPath(artifactDirectory, values.resultId);
        const result = createRunResult(values, {
          location: projectRelativePath(topology.projectRoot, path),
        });
        await save({ artifactDirectory, result });
        return { line: result.line, notSaved: null };
      } catch (error) {
        const notSaved = bounded(
          error instanceof Error ? error.message : String(error),
          200,
        ).replace(/\.$/u, "");
        try {
          const targets = topology?.targets.map(({ name }) => name) ?? [];
          return {
            line: createRunResult(input(targets), { notSaved }).line,
            notSaved,
          };
        } catch {
          // An unexpected value must never replace the command's own outcome.
          return {
            line: `${outcome.outcome === "passed" ? "✓" : "✗"} Rehearsal ${command} ${outcome.outcome} · result not saved`,
            notSaved,
          };
        }
      }
    };
    let result: CommandResult;
    try {
      result = await execute(() => {
        started = { at: now(), ms: performance.now() };
      });
    } catch (error) {
      if (started === null) {
        attachFailureOutcomeLine(
          error,
          `✗ Rehearsal ${command} did not start · nothing was rehearsed`,
        );
        throw error;
      }
      const failure = normalizeReportedCliFailure(error);
      const { line } = await record({
        outcome: isOperationCancelled(failure) ? "cancelled" : "failed",
        proofs: failedProof(failure.context),
        runtimeDurationMs: null,
        failure: {
          category: failure.category,
          code: bounded(failure.code, 128),
          exitCode: failure.exitCode,
          diagnosticId: failure.diagnosticId,
          message: bounded(failure.message),
          suggestions: failure.suggestions
            .slice(0, 8)
            .map((suggestion) => bounded(suggestion)),
          migration: failedMigration(failure.context),
        },
      });
      attachFailureOutcomeLine(error, line);
      throw error;
    }
    if (result.kind !== "rendered" || started === null) return result;
    const data = (result.data ?? {}) as ActionData;
    const { line, notSaved } = await record({
      outcome: "passed",
      proofs: passedProofs(data),
      runtimeDurationMs: data.runtime?.durationMs ?? data.durationMs ?? null,
      failure: null,
    });
    return {
      ...result,
      ...(notSaved === null
        ? {}
        : {
            warnings: [
              ...(result.warnings ?? []),
              `The run result summary was not saved: ${notSaved}.`,
            ],
          }),
      render: (verbosity) => `${result.render(verbosity)}\n\n${line}`,
    };
  };
};
