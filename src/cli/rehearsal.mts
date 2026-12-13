#!/usr/bin/env node
/**
 * Purpose: Parse one CLI request, protect project mutations, and delegate to
 * the typed command registry shared by scripted and guided flows.
 * Run: `npm run rehearsal -- doctor` or `npm run rehearsal -- explain`.
 */

import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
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
import { commandMutatesProject, parseArguments } from "./arguments.mjs";
import type { RehearsalCliFlags } from "./arguments.mjs";
import { unknownCommandError } from "./command_suggestions.mjs";
import { createCliCommandRegistry } from "./commands/cli_commands.mjs";
import { createCliSessionState } from "./command_contract.mjs";
import { createCommandEmitter } from "./presentation/command_output.mjs";
import { renderCliFailureOutput } from "./presentation/failure_output.mjs";
import { createGuidedHome } from "./guided.mjs";
import { createGuidedSession } from "./guided_session.mjs";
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
    throw unknownCommandError(command);
  }
  const exitCode = emitCommand({ command, flags, result });
  if (exitCode !== undefined) process.exitCode = exitCode;
};

/** Runs one locked command with progress and package-integrity checks, then releases it. */
const withProjectOperation = async (
  operation: ProjectOperation | null,
  task: () => Promise<void>,
): Promise<void> => {
  if (operation) {
    activePackageFingerprint = await createInstalledPackageFingerprint({
      packageRoot,
    });
  }
  try {
    await withOperationProgress({ operation, task });
  } finally {
    if (operation) {
      try {
        await assertInstalledPackageFingerprint({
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

const runGuidedSession = createGuidedSession({
  projectRoot,
  state,
  createHome: (runExclusive) =>
    createGuidedHome({
      projectRoot,
      runExclusive,
      topologyCandidateSummary,
      buildRefreshWorkflowPlan,
      planRuntimeStackCleanup: projectCommands.planRuntimeStackCleanup,
      getLastGuidedDetails: () => state.lastGuidedDetails,
      session: state,
    }),
  executeCommand,
  withProjectOperation,
});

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
  if (guided) {
    await runGuidedSession({ flags, planOptions });
    return;
  }
  const operation: ProjectOperation | null =
    !flags.help && !flags.version && commandMutatesProject({ command, flags })
      ? await acquireProjectOperation({ projectRoot, command })
      : null;
  const run = () =>
    withProjectOperation(operation, () =>
      executeCommand({ command, flags, planOptions, guided: false }),
    );
  if (operation && supportsOperationCancellation(command)) {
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
