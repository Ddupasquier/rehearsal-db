#!/usr/bin/env node
/**
 * Purpose: Parse one CLI request, protect project mutations, and delegate to
 * the typed command registry shared by scripted and guided flows.
 * Run: `npm run rehearsal -- doctor` or `npm run rehearsal -- explain`.
 */

import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import * as prompts from "@clack/prompts";
import { RehearsalError } from "../shared/diagnostics.mjs";
import {
  redirectStdoutToStderr,
  writeStdoutResult,
} from "../shared/stdout_redirection.mjs";
import type { RehearsalConfigPathOptions } from "../project/configuration.mjs";
import {
  acquireProjectOperation,
  assertInstalledPackageFingerprint,
  createInstalledPackageFingerprint,
} from "../shared/operation_guard.mjs";
import type {
  InstalledPackageFingerprint,
  ProjectOperation,
} from "../shared/operation_guard.mjs";
import {
  commandMutatesProject,
  parseArguments,
  resetGuidedFlags,
} from "./arguments.mjs";
import type { RehearsalCliFlags } from "./arguments.mjs";
import { usage } from "./commands/basic_command_handlers.mjs";
import { createCliCommandRegistry } from "./commands/cli_commands.mjs";
import {
  createCliSessionState,
  resetCommandSessionState,
} from "./command_contract.mjs";
import { createCommandEmitter } from "./presentation/command_output.mjs";
import { renderCliFailureOutput } from "./presentation/failure_output.mjs";
import { createGuidedHome } from "./guided.mjs";
import { createProjectCommands } from "./commands/project_commands.mjs";
import {
  buildRuntimeStackPlan,
  createRuntimeCommands,
  runRuntimeStackDoctor,
  topologyCandidateSummary,
  topologyCommandEnvironment,
} from "./runtime/runtime_commands.mjs";
import {
  buildRefreshWorkflowPlan,
  createRefreshWorkflow,
} from "./commands/source_commands.mjs";
import {
  installGuidedExitShortcut,
  useStyledPrompts,
} from "./presentation/terminal.mjs";
import {
  runWithOperationCancellation,
  supportsOperationCancellation,
} from "../shared/cancellation.mjs";
import { withOperationProgress } from "../shared/operation_progress.mjs";
import { assertSupportedHostPlatform } from "../shared/host_platform.mjs";

import { notifyStartupUpdate } from "./updates/startup_updates.mjs";

const packageRoot = fileURLToPath(new URL("../../..", import.meta.url));
const projectRoot = process.cwd();
const managerPath = join(
  packageRoot,
  "dist/scripts/runtime/manage_database.mjs",
);
const state = createCliSessionState();
let activePackageFingerprint: InstalledPackageFingerprint | null = null;

const runtimeCommands = createRuntimeCommands({
  packageRoot,
  projectRoot,
  managerPath,
  getActivePackageFingerprint: () => activePackageFingerprint ?? undefined,
});
const projectCommands = createProjectCommands({
  projectRoot,
  runManager: runtimeCommands.runManager,
});
const runRefreshWorkflow = createRefreshWorkflow({
  runRuntimeStack: runtimeCommands.runRuntimeStack,
  prepareDependentTargets: runtimeCommands.prepareDependentTargets,
  topologyCommandEnvironment,
});
const commandRegistry = createCliCommandRegistry({
  projectRoot,
  projectCommands,
  runtimeCommands,
  runRefreshWorkflow,
});
const emitCommand = createCommandEmitter({
  startedAt: new Date(),
  startedMs: performance.now(),
  write: writeStdoutResult,
});
const runGuidedHome = createGuidedHome({
  projectRoot,
  topologyCandidateSummary,
  buildRefreshWorkflowPlan,
  planRuntimeStackCleanup: projectCommands.planRuntimeStackCleanup,
  getLastGuidedDetails: () => state.lastGuidedDetails,
  session: state,
});

const executeCommand = async ({
  command,
  flags,
  planOptions,
  guided,
}: {
  command: string;
  flags: RehearsalCliFlags;
  planOptions: RehearsalConfigPathOptions;
  guided: boolean;
}): Promise<void> => {
  const result = await commandRegistry.execute({
    command,
    flags,
    planOptions,
    guided,
    state,
  });
  if (!result) {
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "CONFIGURATION_INVALID",
      message: `Unknown Rehearsal command: ${command}.\n\n${usage()}`,
      refused: "No Rehearsal command was executed.",
      suggestions: ["Run rehearsal --help to list supported commands."],
    });
  }
  const exitCode = emitCommand({ command, flags, result });
  if (exitCode !== undefined) process.exitCode = exitCode;
};

const main = async () => {
  const { flags, positionals } = parseArguments(process.argv.slice(2));
  const command = positionals.join(" ") || "help";
  const planOptions: RehearsalConfigPathOptions = {
    projectRoot,
    ...(flags.configPath === undefined ? {} : { configPath: flags.configPath }),
  };
  const wantsAutomaticGuide =
    positionals.length === 0 &&
    !flags.help &&
    !flags.json &&
    process.stdin.isTTY &&
    process.stdout.isTTY;
  const guided =
    !flags.help &&
    !flags.version &&
    (command === "guide" || wantsAutomaticGuide);
  // A --json result must be the only thing on stdout. Project code, target
  // progress lines, and libraries that log go to stderr instead.
  if (flags.json && !guided) redirectStdoutToStderr();
  await notifyStartupUpdate({ projectRoot, flags, command, guided });
  if (
    !flags.help &&
    !flags.version &&
    (guided ||
      ![
        "help",
        "version",
        "discover",
        "inspect capabilities",
        "doctor",
        "engine status",
        "engine stop",
        // try checks the host against its own temporary folder, never the cwd.
        "try",
      ].includes(command))
  ) {
    await assertSupportedHostPlatform({ projectRoot });
  }
  const mutating =
    !flags.help &&
    !flags.version &&
    commandMutatesProject({ command, flags, guided });
  const operation: ProjectOperation | null = mutating
    ? await acquireProjectOperation({
        projectRoot,
        command: guided ? "guide" : command,
      })
    : null;
  const run = async () => {
    if (operation) {
      activePackageFingerprint = createInstalledPackageFingerprint({
        packageRoot,
      });
    }
    try {
      await withOperationProgress({
        operation,
        task: async () => {
          if (!guided) {
            await executeCommand({
              command,
              flags,
              planOptions,
              guided: false,
            });
            return;
          }
          if (!process.stdin.isTTY || !process.stdout.isTTY) {
            throw new Error(
              "The guided home screen requires an interactive terminal. Run rehearsal --help to list scriptable commands.",
            );
          }
          flags.guided = true;
          const installExitShortcut = () =>
            installGuidedExitShortcut(flags, {
              beforeExit: () => operation?.releaseSync(),
            });
          let removeGuidedExitShortcut: (() => void) | null =
            installExitShortcut();
          if (useStyledPrompts(flags)) {
            prompts.intro("REHEARSAL · Safe local migration testing");
          }
          try {
            while (true) {
              resetGuidedFlags(flags);
              resetCommandSessionState(state);
              const selected = await runGuidedHome({ flags, planOptions });
              if (!selected) break;
              if (selected === "home") continue;
              const opensApplication = selected === "open";
              if (opensApplication) {
                removeGuidedExitShortcut?.();
                removeGuidedExitShortcut = null;
              }
              try {
                const executeSelected = () =>
                  executeCommand({
                    command: selected,
                    flags,
                    planOptions,
                    guided: true,
                  });
                if (opensApplication) {
                  await runWithOperationCancellation({ task: executeSelected });
                } else {
                  await executeSelected();
                }
              } finally {
                if (opensApplication) {
                  removeGuidedExitShortcut = installExitShortcut();
                }
              }
              if (flags.exitGuidedSession) break;
            }
          } finally {
            removeGuidedExitShortcut?.();
          }
          if (useStyledPrompts(flags)) {
            prompts.outro("See you at the next rehearsal.");
          } else {
            console.log("See you at the next rehearsal.");
          }
        },
      });
    } finally {
      if (operation) {
        try {
          assertInstalledPackageFingerprint({
            packageRoot,
            expected: activePackageFingerprint!,
          });
        } finally {
          activePackageFingerprint = null;
          await operation.release();
        }
      }
    }
  };
  if (operation && !guided && supportsOperationCancellation(command)) {
    await runWithOperationCancellation({ task: run });
  } else {
    await run();
  }
};

try {
  await main();
} catch (error) {
  const failure = renderCliFailureOutput(error, process.argv);
  if (failure.json) {
    writeStdoutResult(failure.text);
  } else {
    console.error(failure.text);
  }
  process.exitCode = failure.exitCode;
}
