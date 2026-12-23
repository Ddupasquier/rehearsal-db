/** Database runtime action handlers shared by guided and scripted CLI flows. */

import { createProgressSpinner } from "../presentation/progress_spinner.mjs";
import {
  buildApplicationEnvironment,
  runHttpProofs,
  startApplicationSession,
} from "../../application/session.mjs";
import { runtimeCompletionAction } from "../../runtime/lifecycle/persistence.mjs";
import { applyRunPersistence } from "../runtime/run_failure_notes.mjs";
import { trackOperationStage } from "../../shared/operation_progress.mjs";
import {
  exactCommands,
  renderedCommand,
  silentCommand,
} from "../command_contract.mjs";
import type {
  CommandContext,
  CommandDefinition,
  CommandResult,
} from "../command_contract.mjs";
import {
  startTopologyApplication,
  topologyCommandEnvironment,
  topologyEnvironmentFiles,
} from "../runtime/runtime_commands.mjs";
import type { createRuntimeCommands } from "../runtime/runtime_commands.mjs";
import type { RecordRuntimeResult } from "../runtime/runtime_results.mjs";
import type { RuntimeAction } from "../runtime/runtime_stack_runner.mjs";
import { runtimeActionCopy } from "../presentation/runtime_action_copy.mjs";
import type { RuntimeActionFollowup } from "../runtime/runtime_action_followup.mjs";
import {
  formatDuration,
  isHumanTerminal,
  terminalStyle,
} from "../presentation/terminal.mjs";

const RUNTIME_ACTIONS: readonly RuntimeAction[] = [
  "run",
  "start",
  "migrate",
  "reset",
  "status",
  "stop",
  "discard",
  "verify",
];

type RuntimeCommands = ReturnType<typeof createRuntimeCommands>;
type RunCandidates = { migrations?: readonly { target: string }[] } | undefined;

const isRuntimeAction = (command: string): command is RuntimeAction =>
  RUNTIME_ACTIONS.includes(command as RuntimeAction);

interface RuntimeActionServices {
  prepareCandidateConfirmation: RuntimeCommands["prepareCandidateConfirmation"];
  prepareDependentTargets: RuntimeCommands["prepareDependentTargets"];
  proveRuntimeStack: RuntimeCommands["proveRuntimeStack"];
  runRuntimeStack: RuntimeCommands["runRuntimeStack"];
  /** Read-only context for the next step, such as candidates waiting after a reset. */
  readFollowup: (
    action: RuntimeAction,
    options: CommandContext["planOptions"],
  ) => Promise<RuntimeActionFollowup>;
}

export const createRuntimeActionHandlers = ({
  recordRuntimeResult,
  ...services
}: RuntimeActionServices & {
  recordRuntimeResult: RecordRuntimeResult;
}): readonly CommandDefinition[] => [
  {
    ...exactCommands("runtime-action", RUNTIME_ACTIONS, async () =>
      silentCommand(),
    ),
    matches: ({ command, flags }) =>
      isRuntimeAction(command) && !(command === "run" && flags.dryRun),
    handle: (context) =>
      recordRuntimeResult(context, (started) =>
        executeRuntimeAction(services, context, started),
      ),
  },
];

const executeRuntimeAction = async (
  {
    prepareCandidateConfirmation,
    prepareDependentTargets,
    proveRuntimeStack,
    runRuntimeStack,
    readFollowup,
  }: RuntimeActionServices,
  { command, flags, planOptions, guided, state }: CommandContext,
  markStarted: () => void,
): Promise<CommandResult> => {
  if (!isRuntimeAction(command)) {
    throw new Error(`Unsupported runtime action: ${command}.`);
  }
  if (flags.dryRun && command !== "run") {
    throw new Error("--dry-run is supported only by rehearsal run.");
  }
  if (
    !(await prepareCandidateConfirmation({
      command,
      flags,
      planOptions,
      session: state,
    }))
  ) {
    return silentCommand();
  }
  markStarted();
  const stack = await runRuntimeStack({
    command,
    flags,
    planOptions,
    session: state,
  });
  const { runtime, topology } = stack;
  const stackEnvironment = topologyCommandEnvironment(topology);
  let preparations: Awaited<ReturnType<typeof prepareDependentTargets>> = [];
  let applicationProof:
    | Awaited<ReturnType<typeof proveRuntimeStack>>["applicationProof"]
    | undefined;
  let dependentProofs: Awaited<
    ReturnType<typeof proveRuntimeStack>
  >["dependentProofs"] = [];
  let httpProofResults: Awaited<ReturnType<typeof runHttpProofs>> = [];
  let applicationReadiness:
    Awaited<ReturnType<typeof startApplicationSession>>["ready"] | undefined;
  const completeFollowups = async (): Promise<void> => {
    preparations = ["run", "reset", "migrate"].includes(command)
      ? await prepareDependentTargets({
          topology,
          environment: stackEnvironment,
        })
      : [];
    if (command !== "run") return;
    const applicationConfig = topology.primary.config.application;
    const mappedApplicationEnvironment = Object.keys(
      applicationConfig.environmentVariables,
    ).length
      ? await buildApplicationEnvironment({
          files: topologyEnvironmentFiles(topology),
          mappings: applicationConfig.environmentVariables,
        })
      : {};
    const proofEnvironment = {
      ...stackEnvironment,
      ...mappedApplicationEnvironment,
    };
    const proofLabel =
      topology.targets.length > 1
        ? "project-owned dependent and application proofs"
        : "project-owned application proof";
    const proofSpinner = createProgressSpinner(flags);
    if (proofSpinner) {
      proofSpinner.start(`Running the ${proofLabel}.`);
    } else if (isHumanTerminal(flags)) {
      console.log(
        `${terminalStyle(flags, "36", "→")} Running the ${proofLabel}.`,
      );
    }
    let applicationSession:
      Awaited<ReturnType<typeof startApplicationSession>> | undefined;
    try {
      const readiness = applicationConfig.readiness;
      if (readiness) {
        applicationSession = await trackOperationStage(
          { phase: "application-start", target: "primary" },
          () =>
            startTopologyApplication({
              topology,
              application: applicationConfig,
              readiness,
            }),
        );
        applicationReadiness = applicationSession.ready;
      }
      ({ applicationProof, dependentProofs } = await proveRuntimeStack({
        topology,
        planOptions,
        environment: proofEnvironment,
      }));
      if (applicationConfig.httpProofs.length) {
        httpProofResults = await trackOperationStage(
          { phase: "http-proof", target: "primary" },
          () =>
            runHttpProofs({
              checks: applicationConfig.httpProofs,
            }),
        );
      }
    } catch (error) {
      if (proofSpinner) proofSpinner.stop("Project proofs did not pass.");
      throw error;
    } finally {
      const ownedSession = applicationSession;
      if (ownedSession)
        await trackOperationStage({ phase: "cleanup", target: "primary" }, () =>
          ownedSession.stop(),
        );
    }
    if (proofSpinner) {
      proofSpinner.stop("Project proofs passed.");
    } else if (isHumanTerminal(flags)) {
      console.log(`${terminalStyle(flags, "32", "✓")} Project proofs passed.`);
    }
  };
  const persistence =
    command === "run"
      ? await applyRunPersistence({
          topology,
          migrations: (state.candidateSet as RunCandidates)?.migrations ?? [],
          operation: completeFollowups,
          stop: async () =>
            (
              await runRuntimeStack({
                command:
                  runtimeCompletionAction(
                    topology.primary.config.lifecycle.run,
                  ) ?? "stop",
                flags,
                planOptions,
                session: state,
              })
            ).runtime,
        })
      : (await completeFollowups(), null);
  const { lifecycleState, nextAction } = runtimeActionCopy({
    action: command,
    sqlite: topology.primary.config.runtime.target === "sqlite",
    hasApplicationLaunch:
      topology.primary.config.application.readiness !== null,
    runtimeState: persistence?.lifecycle.runtimeState,
    // The action has succeeded; context it cannot read only keeps the generic hint.
    ...(await readFollowup(command, planOptions).catch(() => ({}))),
  });
  const data =
    command === "run"
      ? {
          runtime,
          preparations,
          dependentProofs,
          applicationProof,
          applicationReadiness,
          httpProofResults,
          lifecycle: persistence!.lifecycle,
        }
      : {
          ...runtime,
          ...(preparations.length ? { preparations } : {}),
          // The same next step the terminal shows, for scripts and the editor.
          ...(command === "reset" ? { nextAction } : {}),
        };
  if (guided) {
    state.lastGuidedDetails = [
      runtime.output,
      ...preparations.map((preparation) => preparation.output),
      ...dependentProofs.map((proof) => proof.output),
      applicationProof?.output,
      persistence?.lifecycle.stop?.output,
    ]
      .filter(Boolean)
      .join("\n");
  }
  return renderedCommand({
    data,
    render: (value) => {
      const runtimeResult = "runtime" in value ? value.runtime : value;
      const renderedPreparations =
        "preparations" in value ? value.preparations : [];
      const renderedDependentProofs =
        "dependentProofs" in value ? value.dependentProofs : [];
      const renderedApplicationProof =
        "applicationProof" in value ? value.applicationProof : undefined;
      const renderedApplicationReadiness =
        "applicationReadiness" in value
          ? value.applicationReadiness
          : undefined;
      const renderedHttpProofResults =
        "httpProofResults" in value ? value.httpProofResults : [];
      const renderedLifecycle =
        "lifecycle" in value ? value.lifecycle : undefined;
      if (guided) {
        const title =
          runtimeResult.action === "run"
            ? "REHEARSAL PASSED"
            : "ACTION COMPLETE";
        return [
          title,
          `✓ ${runtimeResult.action} completed in ${formatDuration(runtimeResult.durationMs)}`,
          ...renderedPreparations.map(
            (preparation) =>
              `✓ ${preparation.target} preparation passed: ${preparation.command}`,
          ),
          ...renderedDependentProofs.map(
            (proof) => `✓ ${proof.target} proof passed: ${proof.command}`,
          ),
          renderedApplicationProof
            ? `✓ Application proof passed: ${renderedApplicationProof.command}`
            : null,
          renderedApplicationReadiness
            ? `✓ Application became ready at ${renderedApplicationReadiness.url}`
            : null,
          ...renderedHttpProofResults.map(
            (proof) => `✓ ${proof.kind} HTTP proof passed: ${proof.name}`,
          ),
          renderedLifecycle
            ? `✓ Lifecycle ${renderedLifecycle.mode}: ${lifecycleState}; data ${renderedLifecycle.dataState}`
            : null,
          "",
          "Technical output is available from Show details in the guide.",
        ]
          .filter(Boolean)
          .join("\n");
      }
      return [
        runtimeResult.output || `Rehearsal ${runtimeResult.action} completed.`,
        ...renderedPreparations.map(
          (preparation) =>
            `${preparation.target} preparation passed: ${preparation.command}`,
        ),
        ...renderedDependentProofs.map(
          (proof) => `${proof.target} proof passed: ${proof.command}`,
        ),
        renderedApplicationProof
          ? `Application proof passed: ${renderedApplicationProof.command}`
          : null,
        renderedApplicationReadiness
          ? `Application readiness passed: ${renderedApplicationReadiness.url}`
          : null,
        ...renderedHttpProofResults.map(
          (proof) => `${proof.kind} HTTP proof passed: ${proof.name}`,
        ),
        renderedLifecycle
          ? `Lifecycle ${renderedLifecycle.mode}: ${lifecycleState}; data ${renderedLifecycle.dataState}.`
          : null,
        nextAction ? "" : null,
        nextAction,
      ]
        .filter((entry) => entry !== null)
        .join("\n");
    },
  });
};
