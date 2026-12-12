import { describe, expect, it, vi } from "vitest";
import { parseArguments } from "../../../../dist/src/cli/arguments.mjs";
import {
  createCliSessionState,
  renderedCommand,
  silentCommand,
} from "../../../../dist/src/cli/command_contract.mjs";
import { renderCliFailureOutput } from "../../../../dist/src/cli/presentation/failure_output.mjs";
import { createRuntimeResultRecorder } from "../../../../dist/src/cli/runtime/runtime_results.mjs";
import { RehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";

const digest = "b".repeat(64);
const topology = {
  projectRoot: "/project",
  primary: { paths: { artifactDirectory: "/project/.rehearsal" } },
  targets: [{ name: "primary" }],
};
const context = (command = "run") => {
  const state = createCliSessionState();
  state.candidateSet = {
    candidateSha256: digest,
    migrations: [
      {
        target: "primary",
        filename: "20260201000000_add_status.sql",
        sha256: digest,
      },
    ],
  };
  return {
    command,
    flags: parseArguments(["--plain"]).flags,
    planOptions: { projectRoot: "/project" },
    guided: false,
    state,
  };
};
const recorder = (
  save = vi.fn(async () => "/project/.rehearsal/results/x.json"),
) => ({
  save,
  record: createRuntimeResultRecorder({
    loadTopology: vi.fn(async () => topology),
    save,
    now: () => new Date("2026-12-05T12:00:00.000Z"),
  }),
});
const passingRun = (started) => {
  started();
  return renderedCommand({
    data: {
      runtime: { durationMs: 1200.4 },
      preparations: [],
      dependentProofs: [],
      applicationProof: { command: "npm test", output: "ok" },
      httpProofResults: [],
    },
    render: () => "Application proof passed: npm test",
  });
};

describe("runtime result recorder", () => {
  it("saves a passing run and ends human output with its one-line result", async () => {
    const { save, record } = recorder();
    const result = await record(context(), async (started) =>
      passingRun(started),
    );
    const [{ artifactDirectory, result: summary }] = save.mock.calls[0];
    expect(artifactDirectory).toBe("/project/.rehearsal");
    expect(summary).toMatchObject({
      command: "run",
      outcome: "passed",
      runtimeDurationMs: 1200,
      candidateSha256: digest,
      migrations: [{ filename: "20260201000000_add_status.sql" }],
      proofs: [
        {
          kind: "application",
          command: "npm test",
          outcome: "passed",
          exitCode: 0,
        },
      ],
      failure: null,
    });
    expect(summary.resultId).toMatch(/^20261205T120000Z-run-[a-f0-9]{8}$/u);
    const lines = result.render("normal").split("\n");
    expect(lines.at(-1)).toMatch(
      /^✓ Rehearsed 1 migration · proof passed \(npm test\) · \d+ms$/u,
    );
    expect(result.warnings).toBeUndefined();
  });

  it("keeps the command's outcome when its summary cannot be saved", async () => {
    const { record } = recorder(
      vi.fn(async () => {
        throw new Error("The run results directory is not private.");
      }),
    );
    const result = await record(context("verify"), async (started) =>
      passingRun(started),
    );
    expect(result.render("normal")).toMatch(
      /✓ Verification passed · \d+ms · result not saved \(The run results directory is not private\)$/u,
    );
    expect(result.warnings).toEqual([
      "The run result summary was not saved: The run results directory is not private.",
    ]);
  });

  it("saves a failed proof with its exit code and prints the line last, outside JSON", async () => {
    const { save, record } = recorder();
    const failure = new RehearsalError({
      category: "application_proof_failure",
      code: "PROJECT_COMMAND_FAILED",
      message: "The configured application proof did not pass.",
      context: {
        project: "demo",
        label: "application proof",
        proof: {
          kind: "application",
          target: "primary",
          command: "npm test",
          exitCode: 1,
        },
      },
      suggestions: ["Run the command directly in the same project."],
    });
    const thrown = await record(context(), async (started) => {
      started();
      throw failure;
    }).catch((error) => error);
    expect(thrown).toBe(failure);
    expect(save.mock.calls[0][0].result).toMatchObject({
      outcome: "failed",
      proofs: [{ command: "npm test", outcome: "failed", exitCode: 1 }],
      failure: {
        category: "application_proof_failure",
        code: "PROJECT_COMMAND_FAILED",
        exitCode: 8,
        migration: null,
      },
    });
    const human = renderCliFailureOutput(thrown, ["node", "rehearsal", "run"]);
    expect(human.text.split("\n").at(-1)).toMatch(
      /^✗ Proof failed \(npm test, exit 1\) · details in \.rehearsal\/results\/20261205T120000Z-run-[a-f0-9]{8}\.json$/u,
    );
    const json = renderCliFailureOutput(thrown, [
      "node",
      "rehearsal",
      "run",
      "--json",
    ]);
    expect(JSON.parse(json.text).error.code).toBe("PROJECT_COMMAND_FAILED");
  });

  it("saves nothing before the command starts and passes other commands through", async () => {
    const { save, record } = recorder();
    const refused = new RehearsalError({
      category: "migration_candidate_failure",
      code: "CANDIDATE_CONFIRMATION_REQUIRED",
      message:
        "Candidate migration confirmation is required in noninteractive use.",
    });
    const thrown = await record(context(), async () => {
      throw refused;
    }).catch((error) => error);
    expect(thrown).toBe(refused);
    expect(
      renderCliFailureOutput(thrown, ["node", "rehearsal", "run"])
        .text.split("\n")
        .at(-1),
    ).toBe("✗ Rehearsal run did not start · nothing was rehearsed");
    await expect(
      record(context("start"), async (started) => passingRun(started)),
    ).resolves.toMatchObject({ kind: "rendered" });
    await expect(
      record(context("reset"), async () => silentCommand()),
    ).resolves.toEqual(silentCommand());
    expect(save).not.toHaveBeenCalled();
  });

  it("saves the failed file with its target, position and provider location", async () => {
    const run = (failureContext) => {
      const { save, record } = recorder();
      const failure = new RehearsalError({
        category: "migration_candidate_failure",
        code: "MANAGER_RUN_FAILED",
        message: "20260201000000_add_status.sql failed at statement 2.",
        context: failureContext,
      });
      return record(context(), async (started) => {
        started();
        throw failure;
      })
        .catch(() => undefined)
        .then(() => save.mock.calls[0][0].result.failure.migration);
    };
    const located = {
      target: "primary",
      filename: "20260201000000_add_status.sql",
      sha256: digest,
      position: 1,
      count: 1,
      statement: 2,
      line: null,
    };
    await expect(
      run({ action: "run", target: "primary", failedMigration: located }),
    ).resolves.toEqual({
      target: "primary",
      filename: "20260201000000_add_status.sql",
      sha256: digest,
      position: 1,
      statement: 2,
      line: null,
    });
    // A file named without a digest takes the confirmed file's digest.
    await expect(
      run({ failedMigration: { ...located, sha256: null } }),
    ).resolves.toMatchObject({ sha256: digest, position: 1 });
    // SQLite reports `migration`; the position still comes from the confirmed list.
    await expect(
      run({
        migration: {
          filename: "20260201000000_add_status.sql",
          sha256: digest,
        },
      }),
    ).resolves.toEqual({
      target: "primary",
      filename: "20260201000000_add_status.sql",
      sha256: digest,
      position: 1,
      statement: null,
      line: null,
    });
    await expect(
      run({
        failedMigration: {
          ...located,
          filename: "20260301000000_unknown.sql",
          sha256: null,
        },
      }),
    ).resolves.toBeNull();
  });
});
