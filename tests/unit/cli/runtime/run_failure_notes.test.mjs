import { describe, expect, it } from "vitest";
import {
  applyRunPersistence,
  expectedRunStages,
  renderRunFailureNotes,
} from "../../../../dist/src/cli/runtime/run_failure_notes.mjs";
import { renderCliFailureOutput } from "../../../../dist/src/cli/presentation/failure_output.mjs";
import { RehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";

const stage = (phase, target, durationMilliseconds = 1_500) => ({
  id: 1,
  phase,
  target,
  state: "completed",
  startedAt: "2026-12-08T12:00:00.000Z",
  endedAt: "2026-12-08T12:00:01.500Z",
  durationMilliseconds,
});
const topology = ({
  readiness = true,
  httpProofs = [],
  dependents = [],
  run = "stop-after-run",
} = {}) => ({
  projectRoot: "/project",
  dependents,
  targets: [{ name: "primary" }, ...dependents],
  primary: {
    name: "primary",
    config: {
      lifecycle: { run },
      application: {
        ...(readiness ? { readiness: { url: "http://127.0.0.1:3000" } } : {}),
        httpProofs,
      },
    },
  },
});
const migrations = [
  { target: "primary", filename: "a.sql" },
  { target: "primary", filename: "b.sql" },
  { target: "auth", filename: "c.sql" },
];

describe("run failure notes", () => {
  it("lists what completed, what failed and what did not run", () => {
    const dependents = [
      { name: "auth", declaration: { prepareCommand: "npm run seed" } },
    ];
    const expected = expectedRunStages(
      topology({ dependents, httpProofs: [{ name: "home" }] }),
    );
    expect(expected).toEqual([
      { phase: "dependent-preparation", target: "auth" },
      { phase: "application-start", target: "primary" },
      { phase: "application-proof", target: "auth" },
      { phase: "application-proof", target: "primary" },
      { phase: "http-proof", target: "primary" },
    ]);
    expect(
      renderRunFailureNotes({
        stages: {
          completed: [
            stage("runtime-lifecycle", "primary"),
            stage("runtime-lifecycle", "auth"),
            stage("runtime-lifecycle", "primary"),
            stage("dependent-preparation", "auth", 400),
            stage("cleanup", "primary"),
          ],
          failed: {
            ...stage("application-start", "primary", 90_000),
            state: "failed",
          },
        },
        migrations,
        expected,
        mode: "stop-after-run",
        cleanupFailed: false,
      }),
    ).toEqual([
      "Progress:",
      "  ✓ primary: baseline restored, 2 migrations applied",
      "  ✓ auth: baseline restored, 1 migration applied",
      "  ✓ preparation command for auth (400ms)",
      "  ✗ application start after 90.0s",
      "  – not run: proof for auth, proof, HTTP proofs",
      "Sandbox: stopped with its data kept, including the applied migrations (`lifecycle.run` is `stop-after-run`). `npx @rehearsal-db/core open` starts it again; `npx @rehearsal-db/core reset` restores the baseline.",
    ]);
  });

  it("says what remains for each lifecycle and after a failed cleanup", () => {
    const notes = (mode, cleanupFailed = false) =>
      renderRunFailureNotes({
        stages: null,
        migrations: [],
        expected: [],
        mode,
        cleanupFailed,
      });
    expect(notes("keep-until-stop")).toEqual([
      "Sandbox: still available with the applied migrations. Use it with `npx @rehearsal-db/core open`, check it with `npx @rehearsal-db/core verify`, or stop it with `npx @rehearsal-db/core stop`.",
    ]);
    expect(notes("discard-after-run")).toEqual([
      "Sandbox: discarded (`lifecycle.run` is `discard-after-run`); the baseline is unchanged.",
    ]);
    expect(notes("stop-after-run", true)).toEqual([
      "Sandbox: Rehearsal could not finish its automatic cleanup. Run `npx @rehearsal-db/core status` to see what is still running.",
    ]);
  });

  it("prints the notes before the outcome line and leaves JSON unchanged", async () => {
    const failure = new RehearsalError({
      category: "application_proof_failure",
      code: "PROJECT_COMMAND_FAILED",
      message: "The configured application proof did not pass.",
    });
    const error = await applyRunPersistence({
      topology: topology({ readiness: false, run: "keep-until-stop" }),
      migrations,
      operation: async () => {
        throw failure;
      },
      stop: async () => {
        throw new Error("keep-until-stop never stops");
      },
    }).then(
      () => null,
      (caught) => caught,
    );
    expect(error).toBe(failure);
    const human = renderCliFailureOutput(error, []).text;
    expect(human).toContain(
      "\n\nSandbox: still available with the applied migrations.",
    );
    const json = renderCliFailureOutput(error, ["--json"]).text;
    expect(json).not.toContain("Sandbox:");
  });

  it("adds no notes to a cancelled run", async () => {
    const cancelled = new RehearsalError({
      category: "operation_cancelled",
      code: "OPERATION_CANCELLED",
      message: "Cancelled.",
    });
    const error = await applyRunPersistence({
      topology: topology({ run: "keep-until-stop" }),
      migrations,
      operation: async () => {
        throw cancelled;
      },
      stop: async () => undefined,
    }).then(
      () => null,
      (caught) => caught,
    );
    expect(renderCliFailureOutput(error, []).text).not.toContain("Sandbox:");
  });
});
