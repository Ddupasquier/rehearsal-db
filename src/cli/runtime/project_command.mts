/** Run a project-owned preparation command or proof and report its failure usefully. */
import {
  summarizeProjectCommandFailure,
  type SaveApplicationStartupOutput,
} from "../../application/session.mjs";
import type { RuntimeTopologyTarget } from "../../runtime/lifecycle/topology.mjs";
import { parseApplicationCommand } from "../../shared/application_command.mjs";
import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
} from "../../shared/cancellation.mjs";
import {
  RehearsalError,
  redactDiagnosticValue,
} from "../../shared/diagnostics.mjs";
import { runOwnedProcess } from "../../shared/owned_process.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import {
  renderProofOutputTail,
  writeProofOutput,
} from "../results/proof_output.mjs";
import { attachFailureNotes } from "../presentation/failure_output.mjs";
import { projectRelativePath } from "../results/run_result_storage.mjs";

/** A clean project environment plus the runtime's declared additions. */
export const projectCommandEnvironment = (
  additional: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv =>
  createCleanProcessEnvironment({ overrides: additional });

export interface ProjectCommandOutputStorage {
  /** The primary target's `.rehearsal` directory, which also holds run results. */
  readonly artifactDirectory: string;
  readonly projectRoot: string;
  /** The primary target's `lifecycle.run`, which decides what remains to inspect. */
  readonly runLifecycle?: string;
}

const saveProjectCommandOutput = async ({
  storage,
  output,
}: {
  storage: ProjectCommandOutputStorage;
  output: Parameters<typeof writeProofOutput>[0]["output"];
}): Promise<{ location: string | null; notSaved: string | null }> => {
  try {
    const path = await writeProofOutput({
      artifactDirectory: storage.artifactDirectory,
      output,
    });
    return {
      location: projectRelativePath(storage.projectRoot, path),
      notSaved: null,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      location: null,
      notSaved: String(redactDiagnosticValue(reason))
        .slice(0, 200)
        .replace(/\.$/u, ""),
    };
  }
};

/** Output storage needs the primary target's paths; a partial topology withholds output. */
export const outputStorageFor = (topology: {
  readonly projectRoot?: string;
  readonly primary?: Partial<Pick<RuntimeTopologyTarget, "paths" | "config">>;
}): { outputStorage?: ProjectCommandOutputStorage } => {
  const artifactDirectory = topology.primary?.paths?.artifactDirectory;
  if (!artifactDirectory || !topology.projectRoot) return {};
  const runLifecycle = topology.primary?.config?.lifecycle?.run;
  return {
    outputStorage: {
      artifactDirectory,
      projectRoot: topology.projectRoot,
      ...(runLifecycle === undefined ? {} : { runLifecycle }),
    },
  };
};

/** Save a failed application start's output next to run results, when possible. */
export const startupOutputSaver = (
  topology: Parameters<typeof outputStorageFor>[0],
): { saveStartupOutput?: SaveApplicationStartupOutput } => {
  const { outputStorage } = outputStorageFor(topology);
  if (!outputStorage) return {};
  return {
    saveStartupOutput: (output) =>
      saveProjectCommandOutput({
        storage: outputStorage,
        output: { kind: "startup", target: "primary", ...output },
      }),
  };
};

/** Point to the saved output and to a sandbox that is still there to inspect. */
export const projectCommandFailureSuggestions = ({
  label,
  saved,
  lifecycle,
  started,
  canPrintTail = false,
}: {
  label: string;
  saved: { location: string | null; notSaved: string | null } | null;
  lifecycle?: string | undefined;
  started: boolean;
  /** A proof whose project has not opted in to printing its output. */
  canPrintTail?: boolean;
}): string[] => {
  if (!started)
    return [
      "Check that the command is installed and runs from the project directory, then try again.",
    ];
  const suggestions: string[] = [];
  if (saved?.location)
    suggestions.push(
      `Read the ${label}'s output in ${saved.location}; connection strings, tokens and keys are masked.`,
    );
  else if (saved?.notSaved)
    suggestions.push(
      `The ${label}'s output was not saved (${saved.notSaved}); run the command yourself against the sandbox to see it.`,
    );
  if (canPrintTail)
    suggestions.push(
      'If this proof\'s output is safe to show, set `application.proofOutput` to `"print-tail"` to print its last lines here.',
    );
  if (lifecycle !== "discard-after-run")
    suggestions.push(
      "Inspect the migrated sandbox with `npx @rehearsal-db/core open`; it keeps the applied migrations and starts your application.",
    );
  suggestions.push(
    "Fix the failure, then rehearse again with `npx @rehearsal-db/core run`.",
  );
  return suggestions;
};

export const runProjectCommand = async ({
  source,
  configuredRoot,
  label,
  project,
  proof,
  environment = {},
  outputStorage,
  printOutputTail = false,
}: {
  source: string;
  configuredRoot: string;
  label: string;
  project: string;
  proof: Readonly<{
    kind: "preparation" | "dependent" | "application";
    target: string;
  }>;
  environment?: NodeJS.ProcessEnv;
  /** Where a failed command's output is kept; omitted means it is withheld. */
  outputStorage?: ProjectCommandOutputStorage;
  /** The project declared this proof's output safe to show in the terminal. */
  printOutputTail?: boolean;
}) => {
  const [command, ...args] = parseApplicationCommand(
    source,
    "Application proof command",
  );
  const cancellationSignal = getOperationCancellationSignal();
  const result = await runOwnedProcess({
    command,
    args,
    cwd: configuredRoot,
    env: projectCommandEnvironment(environment),
    stdin: "ignore",
    ...(cancellationSignal ? { signal: cancellationSignal } : {}),
  });
  throwIfOperationCancelled();
  if (result.error || result.status !== 0) {
    const saved =
      result.error === undefined && outputStorage
        ? await saveProjectCommandOutput({
            storage: outputStorage,
            output: { ...proof, command: source, ...result },
          })
        : null;
    const failure = new RehearsalError({
      category: "application_proof_failure",
      code: "PROJECT_COMMAND_FAILED",
      message: `The configured ${label} did not pass.`,
      expected: `${source} exits successfully`,
      actual: summarizeProjectCommandFailure({
        ...result,
        ...(saved?.location ? { outputLocation: saved.location } : {}),
      }),
      context: {
        project,
        label,
        proof: {
          ...proof,
          command: source,
          exitCode: result.status ?? null,
          ...(result.error === undefined
            ? { outputFile: saved?.location ?? null }
            : {}),
        },
      },
      refused:
        "Rehearsal did not report the local runtime stack as fully verified.",
      suggestions: projectCommandFailureSuggestions({
        label,
        saved,
        lifecycle: outputStorage?.runLifecycle,
        started: result.error === undefined,
        canPrintTail:
          !printOutputTail &&
          proof.kind !== "preparation" &&
          result.error === undefined,
      }),
      ...(result.error === undefined ? {} : { cause: result.error }),
    });
    if (printOutputTail && result.error === undefined)
      attachFailureNotes(failure, renderProofOutputTail(result));
    throw failure;
  }
  return {
    command: source,
    output: String(redactDiagnosticValue(String(result.stdout ?? "").trim())),
  };
};
