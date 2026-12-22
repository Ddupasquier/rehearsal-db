/** Point mistyped commands and options at what the user most likely meant. */

import { RehearsalError } from "../shared/diagnostics.mjs";
import { usage } from "./commands/basic_command_handlers.mjs";

/** Options that take no value. */
export const BOOLEAN_OPTIONS = Object.freeze([
  "--json",
  "--help",
  "--version",
  "--verbose",
  "--debug",
  "--dry-run",
  "--write",
  "--keep",
  "--plain",
  "--include-runtime",
  "--include-images",
  "--images-only",
]);

/** Options written as `--name=value`. */
export const VALUE_OPTIONS = Object.freeze([
  "--receipt",
  "--config",
  "--confirm-candidates",
  "--confirm-cleanup",
  "--confirm-stop",
  "--confirm-engine-stop",
  "--confirm-workloads",
  "--confirm-managed",
  "--proposal",
  "--confirm-source-access",
  "--confirm-source-retirement",
  "--confirm-refresh",
  "--confirm-identity",
  "--identity",
  "--show-passwords",
  "--user",
  "--confirm-sign-in",
  "--email-variable",
  "--subject-variable",
  "--providers",
  "--remove",
  "--records",
  "--ledger",
  "--through",
  "--assets",
  "--native-identity",
  "--source-sha256",
  "--candidate-sha256",
  "--target",
  "--image-id",
]);

const SHORT_OPTIONS: Readonly<Record<string, string>> = Object.freeze({
  "-h": "--help",
  "-V": "--version",
});

/** Optimal-string-alignment distance: edits plus adjacent transpositions. */
export const editDistance = (left: string, right: string): number => {
  const rows = Array.from({ length: left.length + 1 }, (_, index) => [
    index,
    ...Array<number>(right.length).fill(0),
  ]);
  for (let column = 1; column <= right.length; column += 1)
    rows[0]![column] = column;
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      let best = Math.min(
        rows[row - 1]![column]! + 1,
        rows[row]![column - 1]! + 1,
        rows[row - 1]![column - 1]! + cost,
      );
      if (
        row > 1 &&
        column > 1 &&
        left[row - 1] === right[column - 2] &&
        left[row - 2] === right[column - 1]
      )
        best = Math.min(best, rows[row - 2]![column - 2]! + 1);
      rows[row]![column] = best;
    }
  }
  return rows[left.length]![right.length]!;
};

/** The single closest candidate within a third of the input's length, if any. */
export const closestMatch = (
  input: string,
  candidates: readonly string[],
): string | null => {
  const limit = Math.max(1, Math.floor(input.length / 3));
  let best: { candidate: string; distance: number } | null = null;
  for (const candidate of candidates) {
    const distance = editDistance(input, candidate);
    if (distance <= limit && (!best || distance < best.distance))
      best = { candidate, distance };
  }
  return best?.candidate ?? null;
};

let knownCommands: readonly string[] | undefined;

/** Command names from the default help, longest first, without options. */
export const commandNames = (): readonly string[] =>
  (knownCommands ??= Object.freeze(
    [
      ...new Set(
        usage()
          .split("\n")
          .filter((line) => /^ {2}[a-z]/u.test(line))
          .map((line) => {
            const words: string[] = [];
            for (const word of line.trim().split(/\s+/u)) {
              if (!/^[a-z][a-z-]*$/u.test(word)) break;
              words.push(word);
              if (line.trim().startsWith(`${words.join(" ")}  `)) break;
            }
            return words.join(" ");
          })
          .filter(Boolean),
      ),
    ].sort((left, right) => right.length - left.length),
  ));

const HELP_FOR_COMMANDS = "Run rehearsal --help to list supported commands.";
const HELP_FOR_OPTIONS = "Run rehearsal --help to list supported options.";

const invalidInput = (message: string, suggestions: readonly string[]) =>
  new RehearsalError({
    category: "configuration_invalid",
    code: "CONFIGURATION_INVALID",
    message,
    refused: "No Rehearsal command was executed.",
    suggestions: [...suggestions],
  });

/** An unknown command, with the closest command or the subcommands it needs. */
export const unknownCommandError = (command: string): RehearsalError => {
  const names = commandNames();
  const message = `Unknown Rehearsal command: ${command}.`;
  const known = names.find((name) => command.startsWith(`${name} `));
  if (known) {
    const extra = command.slice(known.length + 1);
    return invalidInput(message, [
      `rehearsal ${known} does not take "${extra}". Options are written as --name=value.`,
      HELP_FOR_COMMANDS,
    ]);
  }
  const subcommands = names
    .filter((name) => name.startsWith(`${command} `))
    .map((name) => name.slice(command.length + 1))
    .sort();
  if (subcommands.length > 0)
    return invalidInput(message, [
      `rehearsal ${command} needs one of: ${subcommands.join(", ")}.`,
      HELP_FOR_COMMANDS,
    ]);
  const closest = closestMatch(command, names);
  return invalidInput(message, [
    ...(closest ? [`Did you mean rehearsal ${closest}?`] : []),
    HELP_FOR_COMMANDS,
  ]);
};

const describeOption = (name: string): string =>
  (VALUE_OPTIONS as readonly string[]).includes(name)
    ? `${name}=<value>`
    : name;

/** An unknown or malformed option, with the closest supported option. */
export const unknownOptionError = (argument: string): RehearsalError => {
  const name = argument.split("=")[0]!;
  if (
    (VALUE_OPTIONS as readonly string[]).includes(name) &&
    !argument.includes("=")
  )
    return invalidInput(`The ${name} option needs a value.`, [
      `Write it as ${name}=<value>, with an equals sign and no space.`,
    ]);
  if ((BOOLEAN_OPTIONS as readonly string[]).includes(name))
    return invalidInput(`The ${name} option takes no value.`, [
      `Write it as ${name}.`,
    ]);
  const message = `Unknown Rehearsal option: ${argument}.`;
  if (!argument.startsWith("--")) {
    const letter = argument.slice(1, 2).toLowerCase();
    const matches = [
      ...Object.entries(SHORT_OPTIONS)
        .filter(([short]) => short.slice(1).toLowerCase() === letter)
        .map(([short, long]) => `${short} (${long})`),
      ...[...BOOLEAN_OPTIONS, ...VALUE_OPTIONS]
        .filter(
          (option) =>
            option.slice(2, 3) === letter &&
            !Object.values(SHORT_OPTIONS).includes(option),
        )
        .map(describeOption),
    ].slice(0, 3);
    return invalidInput(message, [
      ...(letter && matches.length
        ? [`Did you mean ${matches.join(" or ")}?`]
        : []),
      HELP_FOR_OPTIONS,
    ]);
  }
  const closest = closestMatch(name, [...BOOLEAN_OPTIONS, ...VALUE_OPTIONS]);
  return invalidInput(message, [
    ...(closest ? [`Did you mean ${describeOption(closest)}?`] : []),
    HELP_FOR_OPTIONS,
  ]);
};
