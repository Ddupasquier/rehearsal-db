/** Assemble the CLI command families into one ordered typed registry. */

import { createApplicationCommandHandlers } from "./application_command_handlers.mjs";
import { createAssistantCommandHandlers } from "./assistant_command_handlers.mjs";
import { createManagedCommandHandlers } from "./managed_command_handlers.mjs";
import { createContainerCommandHandlers } from "./container_command_handlers.mjs";
import { createEngineCommandHandlers } from "./engine_command_handlers.mjs";
import { createCapabilityCommandHandlers } from "./capability_command_handlers.mjs";
import { createBasicCommandHandlers } from "./basic_command_handlers.mjs";
import { createCommandRegistry } from "../command_registry.mjs";
import { createIdentityCommandHandlers } from "./identity_command_handlers.mjs";
import { createTestAccountCommandHandlers } from "./test_account_command_handlers.mjs";
import { createLocalSignInCommandHandlers } from "./local_sign_in_command_handlers.mjs";
import { createIdentityDraftCommandHandlers } from "./identity_draft_command_handlers.mjs";
import { createInspectionCommandHandlers } from "./inspection_command_handlers.mjs";
import { createEditorCommandHandlers } from "./editor_command_handlers.mjs";
import { createWorkloadCommandHandlers } from "./workload_command_handlers.mjs";
import { createProjectCommandHandlers } from "./project_command_handlers.mjs";
import { createRuntimeActionHandlers } from "./runtime_action_handlers.mjs";
import { createSourceCommandHandlers } from "./source_command_handlers.mjs";
import { createTryCommandHandlers } from "./try_command_handlers.mjs";
import { createRuntimeResultRecorder } from "../runtime/runtime_results.mjs";
import { topologyCandidateSummary } from "../runtime/runtime_planning.mjs";
import type { createProjectCommands } from "./project_commands.mjs";
import type { createRuntimeCommands } from "../runtime/runtime_commands.mjs";
import type { createRefreshWorkflow } from "./source_commands.mjs";

type ProjectCommands = ReturnType<typeof createProjectCommands>;
type RuntimeCommands = ReturnType<typeof createRuntimeCommands>;
type RefreshWorkflow = ReturnType<typeof createRefreshWorkflow>;

export const createCliCommandRegistry = ({
  projectRoot,
  projectCommands,
  runtimeCommands,
  runRefreshWorkflow,
}: {
  projectRoot: string;
  projectCommands: ProjectCommands;
  runtimeCommands: RuntimeCommands;
  runRefreshWorkflow: RefreshWorkflow;
}) =>
  createCommandRegistry([
    ...createBasicCommandHandlers(),
    ...createTryCommandHandlers(),
    ...createCapabilityCommandHandlers(),
    ...createProjectCommandHandlers({
      projectRoot,
      runSetup: projectCommands.runSetup,
      runBaselinePreparation: projectCommands.runBaselinePreparation,
      runCleanup: projectCommands.runCleanup,
    }),
    ...createSourceCommandHandlers({ runRefreshWorkflow }),
    ...createIdentityCommandHandlers({
      loadIdentityClaimPlan: projectCommands.loadIdentityClaimPlan,
      loadIdentityPolicy: projectCommands.loadIdentityPolicy,
      startRuntimeApplication: runtimeCommands.startRuntimeApplication,
    }),
    ...createTestAccountCommandHandlers(),
    ...createLocalSignInCommandHandlers(),
    ...createIdentityDraftCommandHandlers(),
    ...createAssistantCommandHandlers(),
    ...createInspectionCommandHandlers(),
    ...createWorkloadCommandHandlers(),
    ...createManagedCommandHandlers(),
    ...createContainerCommandHandlers(),
    ...createEngineCommandHandlers(),
    ...createEditorCommandHandlers(),
    ...createApplicationCommandHandlers({
      openRuntimeApplication: runtimeCommands.openRuntimeApplication,
    }),
    ...createRuntimeActionHandlers({
      prepareCandidateConfirmation:
        runtimeCommands.prepareCandidateConfirmation,
      prepareDependentTargets: runtimeCommands.prepareDependentTargets,
      proveRuntimeStack: runtimeCommands.proveRuntimeStack,
      runRuntimeStack: runtimeCommands.runRuntimeStack,
      countCandidates: async (planOptions) =>
        (await topologyCandidateSummary(planOptions)).candidateCount,
      recordRuntimeResult: createRuntimeResultRecorder(),
    }),
  ]);
