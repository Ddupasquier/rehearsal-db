/**
 * The guided session loop. Each action takes the project lock only while it runs and
 * uses the same cancellation as the typed command. Ctrl+Z exits only from the guide's
 * menus; an interrupted action is cancelled and the guide exits with its failure code.
 */
import * as prompts from "@clack/prompts";
import type { RehearsalConfigPathOptions } from "../project/configuration.mjs";
import {
  runWithOperationCancellation,
  supportsOperationCancellation,
} from "../shared/cancellation.mjs";
import {
  acquireProjectOperation,
  projectOperationKind,
  type ProjectOperation,
} from "../shared/operation_guard.mjs";
import {
  guidedActionMutatesProject,
  resetGuidedFlags,
  type RehearsalCliFlags,
} from "./arguments.mjs";
import {
  resetCommandSessionState,
  type CliSessionState,
} from "./command_contract.mjs";
import type { GuidedExclusiveStep } from "./guided.mjs";
import {
  installGuidedExitShortcut,
  useStyledPrompts,
} from "./presentation/terminal.mjs";

type GuidedHome = (input: {
  flags: RehearsalCliFlags;
  planOptions: RehearsalConfigPathOptions;
}) => Promise<string | null>;

export const createGuidedSession = ({
  projectRoot,
  state,
  createHome,
  executeCommand,
  withProjectOperation,
}: {
  projectRoot: string;
  state: CliSessionState;
  createHome: (runExclusive: GuidedExclusiveStep) => GuidedHome;
  executeCommand: (input: {
    command: string;
    flags: RehearsalCliFlags;
    planOptions: RehearsalConfigPathOptions;
    guided: boolean;
  }) => Promise<void>;
  withProjectOperation: (
    operation: ProjectOperation | null,
    task: () => Promise<void>,
  ) => Promise<void>;
}) => {
  /** A project lock taken by a step that runs from the home menu, such as policy review. */
  let homeOperation: ProjectOperation | null = null;
  const runExclusive: GuidedExclusiveStep = async (command, task) => {
    const operation = await acquireProjectOperation({
      projectRoot,
      command: projectOperationKind(command),
    });
    homeOperation = operation;
    try {
      return await task();
    } finally {
      homeOperation = null;
      await operation.release();
    }
  };
  const runGuidedHome = createHome(runExclusive);

  const runAction = async ({
    selected,
    flags,
    planOptions,
  }: {
    selected: string;
    flags: RehearsalCliFlags;
    planOptions: RehearsalConfigPathOptions;
  }): Promise<void> => {
    const operation = guidedActionMutatesProject(selected)
      ? await acquireProjectOperation({
          projectRoot,
          command: projectOperationKind(selected),
        })
      : null;
    const run = () =>
      withProjectOperation(operation, () =>
        executeCommand({ command: selected, flags, planOptions, guided: true }),
      );
    if (operation && supportsOperationCancellation(selected)) {
      await runWithOperationCancellation({ task: run });
    } else {
      await run();
    }
  };

  return async ({
    flags,
    planOptions,
  }: {
    flags: RehearsalCliFlags;
    planOptions: RehearsalConfigPathOptions;
  }): Promise<void> => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error(
        "The guided home screen requires an interactive terminal. Run rehearsal --help to list scriptable commands.",
      );
    }
    flags.guided = true;
    const installExitShortcut = () =>
      installGuidedExitShortcut(flags, {
        beforeExit: () => homeOperation?.releaseSync(),
      });
    let removeExitShortcut: (() => void) | null = installExitShortcut();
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
        removeExitShortcut();
        removeExitShortcut = null;
        try {
          await runAction({ selected, flags, planOptions });
        } finally {
          removeExitShortcut = installExitShortcut();
        }
        if (flags.exitGuidedSession) break;
      }
    } finally {
      removeExitShortcut?.();
    }
    if (useStyledPrompts(flags)) {
      prompts.outro("See you at the next rehearsal.");
    } else {
      console.log("See you at the next rehearsal.");
    }
  };
};
