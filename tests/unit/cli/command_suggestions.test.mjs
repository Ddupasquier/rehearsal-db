import { describe, expect, it } from "vitest";
import { parseArguments } from "../../../dist/src/cli/arguments.mjs";
import {
  closestMatch,
  commandNames,
  editDistance,
  unknownCommandError,
  unknownOptionError,
} from "../../../dist/src/cli/command_suggestions.mjs";
import { usage } from "../../../dist/src/cli/commands/basic_command_handlers.mjs";
import { normalizeRehearsalError } from "../../../dist/src/shared/diagnostics.mjs";

const HELP_COMMANDS = "Run rehearsal --help to list supported commands.";
const HELP_OPTIONS = "Run rehearsal --help to list supported options.";

const parseFailure = (args) => {
  try {
    parseArguments(args);
  } catch (error) {
    return normalizeRehearsalError(error);
  }
  throw new Error("Expected the arguments to be refused.");
};

describe("command suggestions", () => {
  it("measures edits and adjacent transpositions", () => {
    expect(editDistance("doctor", "doctor")).toBe(0);
    expect(editDistance("doctr", "doctor")).toBe(1);
    expect(editDistance("statsu", "status")).toBe(1);
    expect(closestMatch("verfiy", ["verify", "version"])).toBe("verify");
    expect(closestMatch("zzz", ["verify"])).toBeNull();
  });

  it("reads command names from the default help, without paused prototypes", () => {
    const names = commandNames();
    expect(names).toEqual(
      expect.arrayContaining([
        "doctor",
        "run",
        "setup",
        "baseline create",
        "inspect capabilities",
        "cleanup containers",
        "result",
      ]),
    );
    expect(names.some((name) => name.startsWith("managed"))).toBe(false);
    expect(names.every((name) => /^[a-z][a-z -]*$/u.test(name))).toBe(true);
  });

  it.each([
    ["doctr", ["Did you mean rehearsal doctor?", HELP_COMMANDS]],
    ["candidate", ["Did you mean rehearsal candidates?", HELP_COMMANDS]],
    [
      "inspect",
      [
        "rehearsal inspect needs one of: baseline, capabilities, impact, insights, migrations, plan, sizing, source.",
        HELP_COMMANDS,
      ],
    ],
    [
      "run now",
      [
        'rehearsal run does not take "now". Options are written as --name=value.',
        HELP_COMMANDS,
      ],
    ],
    ["not-a-rehearsal-command", [HELP_COMMANDS]],
  ])(
    "suggests a next step for the unknown command %s",
    (command, suggestions) => {
      expect(
        normalizeRehearsalError(unknownCommandError(command)),
      ).toMatchObject({
        category: "configuration_invalid",
        exitCode: 2,
        message: `Unknown Rehearsal command: ${command}.`,
        suggestions,
      });
    },
  );
});

describe("option suggestions", () => {
  it("asks for an equals sign when a value option is written with a space", () => {
    expect(
      parseFailure(["doctor", "--config", "apps/web/rehearsal.config.mjs"]),
    ).toMatchObject({
      exitCode: 2,
      message: "The --config option needs a value.",
      suggestions: [
        "Write it as --config=<value>, with an equals sign and no space.",
      ],
    });
  });

  it("refuses a value on an option that takes none", () => {
    expect(parseFailure(["doctor", "--json=true"])).toMatchObject({
      message: "The --json option takes no value.",
      suggestions: ["Write it as --json."],
    });
  });

  it.each([
    ["-v", "Did you mean -V (--version) or --verbose?"],
    ["-j", "Did you mean --json?"],
    ["--jsno", "Did you mean --json?"],
    ["--confg=rehearsal.config.mjs", "Did you mean --config=<value>?"],
  ])("suggests the intended option for %s", (option, hint) => {
    expect(parseFailure(["doctor", option])).toMatchObject({
      message: `Unknown Rehearsal option: ${option}.`,
      suggestions: [hint, HELP_OPTIONS],
    });
  });

  it("no longer treats a short option as a command name", () => {
    expect(() => parseArguments(["-v"])).toThrow(
      "Unknown Rehearsal option: -v.",
    );
    expect(unknownOptionError("-").suggestions).toEqual([HELP_OPTIONS]);
  });
});

describe("help", () => {
  it("leaves paused prototype commands out of the default help", () => {
    expect(usage()).not.toContain("managed");
    expect(usage({ includePaused: true })).toContain(
      "Paused prototype commands:\n  managed example",
    );
  });
});
