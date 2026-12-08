/** `rehearsal try`: a complete first rehearsal on bundled sample data. */

import { RehearsalError } from "../../shared/diagnostics.mjs";
import { exactCommands, silentCommand } from "../command_contract.mjs";
import type { CommandDefinition } from "../command_contract.mjs";

export const createTryCommandHandlers = (): readonly CommandDefinition[] => [
  exactCommands("try", ["try"], async ({ flags }) => {
    if (flags.json || flags.configPath !== undefined)
      throw new RehearsalError({
        category: "configuration_invalid",
        code: "CONFIGURATION_INVALID",
        message: flags.json
          ? "rehearsal try is a guided walkthrough with no --json output."
          : "rehearsal try always uses its bundled sample, so it takes no --config.",
        refused: "rehearsal try created no sample folder or database.",
        suggestions: [
          "Run npx @rehearsal-db/core try on its own, optionally with --keep.",
        ],
      });
    const { runTryRehearsal } = await import("../try/try_rehearsal.mjs");
    return silentCommand({
      exitCode: await runTryRehearsal({ keep: flags.keep }),
    });
  }),
];
