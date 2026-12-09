import { describe, expect, it } from "vitest";
import {
  commandMutatesProject,
  guidedActionMutatesProject,
  parseArguments,
  resetGuidedFlags,
} from "../../../dist/src/cli/arguments.mjs";
import {
  RehearsalError,
  normalizeRehearsalError,
} from "../../../dist/src/shared/diagnostics.mjs";

describe("CLI arguments", () => {
  it("keeps confirmed VM shutdown independent of project configuration locks", () => {
    const flags = parseArguments([
      "engine",
      "stop",
      `--confirm-engine-stop=${"a".repeat(64)}`,
    ]).flags;
    expect(flags.engineStopConfirmation).toBe("a".repeat(64));
    for (const command of ["engine status", "engine stop"])
      expect(commandMutatesProject({ command, flags })).toBe(false);
    resetGuidedFlags(flags);
    expect(flags.engineStopConfirmation).toBeUndefined();
  });
  it("classifies workload recovery as local-user metadata, not a project mutation", () => {
    const flags = parseArguments([
      "workloads",
      "recover",
      `--confirm-workloads=${"a".repeat(64)}`,
    ]).flags;
    expect(flags.workloadConfirmation).toBe("a".repeat(64));
    expect(commandMutatesProject({ command: "workloads recover", flags })).toBe(
      false,
    );
    resetGuidedFlags(flags);
    expect(flags.workloadConfirmation).toBeUndefined();
  });
  it("separates commands from supported flags", () => {
    const { flags, positionals } = parseArguments([
      "identity",
      "claim",
      "--identity=owner",
      "--confirm-identity=digest",
      "--config=rehearsal.config.mjs",
      "--json",
      "--version",
    ]);

    expect(positionals).toEqual(["identity", "claim"]);
    expect(flags).toMatchObject({
      identityName: "owner",
      identityConfirmation: "digest",
      configPath: "rehearsal.config.mjs",
      json: true,
      version: true,
    });
  });

  it("accepts the conventional short version flag", () => {
    expect(parseArguments(["-V"]).flags.version).toBe(true);
  });

  it.each(["--surprise", "--checksum", "--candidate", "--baseline"])(
    "classifies unknown option %s as invalid input regardless of its text",
    (option) => {
      let failure;
      try {
        parseArguments(["doctor", option]);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(RehearsalError);
      expect(normalizeRehearsalError(failure)).toMatchObject({
        category: "configuration_invalid",
        code: "CONFIGURATION_INVALID",
        exitCode: 2,
        message: `Unknown Rehearsal option: ${option}.`,
        suggestions: ["Run rehearsal --help to list supported options."],
      });
    },
  );

  it("clears one-action guided state without clearing display preferences", () => {
    const flags = parseArguments([
      "--plain",
      "--verbose",
      "--write",
      "--include-images",
      "--confirm-refresh=digest",
    ]).flags;

    resetGuidedFlags(flags);

    expect(flags).toMatchObject({
      plain: true,
      verbosity: "verbose",
      write: false,
      includeImages: false,
      refreshConfirmation: undefined,
    });
  });

  it("locks only commands that can change project state", () => {
    const flags = parseArguments([]).flags;

    expect(commandMutatesProject({ command: "doctor", flags })).toBe(false);
    expect(commandMutatesProject({ command: "run", flags })).toBe(true);
    expect(commandMutatesProject({ command: "open", flags })).toBe(true);
    expect(
      commandMutatesProject({
        command: "run",
        flags: { ...flags, dryRun: true },
      }),
    ).toBe(false);
    expect(
      commandMutatesProject({
        command: "cleanup",
        flags: { ...flags, write: true },
      }),
    ).toBe(true);
  });

  it("locks every guided action that could change the project, whatever its flags", () => {
    const flags = parseArguments([]).flags;
    for (const command of [
      "run",
      "refresh",
      "reset",
      "open",
      "setup",
      "cleanup",
    ])
      expect(guidedActionMutatesProject(command)).toBe(true);
    for (const command of [
      "status",
      "doctor",
      "verify",
      "candidates",
      "explain",
    ])
      expect(guidedActionMutatesProject(command)).toBe(false);
    // The guide sets refresh's confirmation while the action runs, so the
    // flag-based rule alone would leave it unlocked.
    expect(commandMutatesProject({ command: "refresh", flags })).toBe(false);
  });

  it("keeps stale-stop previews read-only and locks only an exact confirmed stop", () => {
    const preview = parseArguments(["stop-stale", "--json"]);
    expect(
      commandMutatesProject({ command: "stop-stale", flags: preview.flags }),
    ).toBe(false);
    const apply = parseArguments([
      "stop-stale",
      `--confirm-stop=${"a".repeat(64)}`,
    ]);
    expect(apply.flags.stopConfirmation).toBe("a".repeat(64));
    expect(
      commandMutatesProject({ command: "stop-stale", flags: apply.flags }),
    ).toBe(true);
    expect(
      commandMutatesProject({
        command: "configuration review",
        flags: parseArguments(["--proposal=proposal.json"]).flags,
      }),
    ).toBe(false);
  });

  it("keeps impact preview offline and locks measurement even without confirmation or with dry-run", () => {
    const preview = parseArguments([
      "inspect",
      "impact",
      "--target=publication",
      "--json",
    ]);
    expect(preview.positionals).toEqual(["inspect", "impact"]);
    expect(preview.flags.target).toBe("publication");
    expect(
      commandMutatesProject({
        command: "inspect impact",
        flags: preview.flags,
      }),
    ).toBe(false);
    const measurement = parseArguments([
      "measure",
      "impact",
      "--target=primary",
      `--confirm-candidates=${"a".repeat(64)}`,
    ]);
    expect(measurement.flags.confirmation).toBe("a".repeat(64));
    expect(measurement.flags.target).toBe("primary");
    for (const flags of [
      measurement.flags,
      parseArguments([]).flags,
      parseArguments(["--dry-run"]).flags,
    ]) {
      expect(commandMutatesProject({ command: "measure impact", flags })).toBe(
        true,
      );
    }
  });
});
