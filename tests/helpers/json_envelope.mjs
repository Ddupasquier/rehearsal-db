import { renderedCommand } from "../../dist/src/cli/command_contract.mjs";
import { createCommandEmitter } from "../../dist/src/cli/presentation/command_output.mjs";

/** The `--json` envelope the CLI writes for a command's data, parsed. */
export const jsonEnvelope = (command, data) => {
  const written = [];
  createCommandEmitter({
    startedAt: new Date("2026-12-31T00:00:00.000Z"),
    startedMs: 0,
    write: (output) => written.push(output),
  })({
    command,
    flags: { json: true },
    result: renderedCommand({ data, render: () => "" }),
  });
  return JSON.parse(written[0]);
};
