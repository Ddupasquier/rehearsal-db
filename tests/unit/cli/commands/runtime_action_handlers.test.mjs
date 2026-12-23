import { describe, expect, it, vi } from "vitest";
import { parseArguments } from "../../../../dist/src/cli/arguments.mjs";
import { createCliSessionState } from "../../../../dist/src/cli/command_contract.mjs";
import { createRuntimeActionHandlers } from "../../../../dist/src/cli/commands/runtime_action_handlers.mjs";

const topology = (mode = "stop-after-run") => {
  const primary = {
    name: "primary",
    primary: true,
    paths: { applicationEnvironment: "/tmp/runtime.env" },
    config: {
      runtime: { target: "postgresql" },
      lifecycle: { run: mode, open: "keep-until-stop" },
      application: {
        startCommand: "npm run dev",
        proofCommand: "npm test",
        environmentVariables: {},
        readiness: null,
        httpProofs: [],
      },
    },
  };
  return {
    projectRoot: "/tmp/rehearsal-runtime-handler",
    primary,
    dependents: [],
    targets: [primary],
  };
};

const context = () => ({
  command: "run",
  flags: parseArguments(["--plain"]).flags,
  planOptions: { projectRoot: "/tmp/rehearsal-runtime-handler" },
  guided: false,
  state: createCliSessionState(),
});

const services = ({
  mode = "stop-after-run",
  proofError,
  readiness = null,
  candidates = 0,
  candidateError,
} = {}) => {
  const activeTopology = topology(mode);
  activeTopology.primary.config.application.readiness = readiness;
  const runRuntimeStack = vi.fn(async ({ command }) => ({
    topology: activeTopology,
    runtime: {
      action: command,
      durationMs: 1,
      output: `${command} complete`,
    },
  }));
  return {
    recordRuntimeResult: (_context, execute) => execute(() => undefined),
    prepareCandidateConfirmation: vi.fn(async () => true),
    prepareDependentTargets: vi.fn(async () => []),
    proveRuntimeStack: vi.fn(async () => {
      if (proofError) throw proofError;
      return {
        applicationProof: { command: "npm test", output: "passed" },
        dependentProofs: [],
      };
    }),
    runRuntimeStack,
    readFollowup: vi.fn(async (action) => {
      if (action !== "reset") return {};
      if (candidateError) throw candidateError;
      return { waitingCandidates: candidates };
    }),
  };
};

const launchReadiness = {
  url: "http://127.0.0.1:5173/health",
  expectedStatus: 200,
  timeoutSeconds: 5,
};

describe("runtime action lifecycle policy", () => {
  it("does not send a database-only project to an application launch after run, start or reset", async () => {
    for (const command of ["run", "start", "reset"]) {
      const [handler] = createRuntimeActionHandlers(
        services({ mode: "keep-until-stop" }),
      );
      const result = await handler.handle({ ...context(), command });
      const output = result.render("normal");
      expect(output).not.toContain("rehearsal open");
      expect(output).toContain("rehearsal verify");
      if (command === "run")
        expect(output).toContain(
          "rehearsal command is complete; the database remains running",
        );
    }
  });
  it("preserves the application-open next step when a launch readiness contract is configured", async () => {
    const [handler] = createRuntimeActionHandlers(
      services({
        readiness: {
          url: "http://127.0.0.1:5173/health",
          expectedStatus: 200,
          timeoutSeconds: 5,
        },
      }),
    );
    const result = await handler.handle({ ...context(), command: "start" });
    expect(result.render("normal")).toContain("rehearsal open");
  });
  it("describes SQLite file availability without claiming a database daemon or Storage service", async () => {
    for (const mode of ["keep-until-stop", "stop-after-run"]) {
      const injected = services({ mode });
      const run = injected.runRuntimeStack.getMockImplementation();
      injected.runRuntimeStack.mockImplementation(async (args) => {
        const result = await run(args);
        result.topology.primary.config.runtime.target = "sqlite";
        return result;
      });
      const [handler] = createRuntimeActionHandlers(injected);
      const result = await handler.handle(context());
      const output = result.render("normal");
      expect(output).toContain(
        mode === "keep-until-stop"
          ? "SQLite file enabled"
          : "SQLite file paused",
      );
      expect(output).not.toContain("database remains running");
      expect(output).not.toContain("Storage");
      expect(result.data.lifecycle.runtimeState).toBe(
        mode === "keep-until-stop" ? "running" : "stopped",
      );
    }
  });
  it("stops after a successful run and reports preserved data", async () => {
    const injected = services();
    const [handler] = createRuntimeActionHandlers(injected);
    const result = await handler.handle(context());

    expect(
      injected.runRuntimeStack.mock.calls.map(([call]) => call.command),
    ).toEqual(["run", "stop"]);
    expect(result.data.lifecycle).toMatchObject({
      mode: "stop-after-run",
      runtimeState: "stopped",
      dataState: "preserved",
    });
    expect(result.render("normal")).toContain(
      "runtime was stopped with its database and Storage changes preserved",
    );
  });

  it("stops the runtime when a project proof fails", async () => {
    const failure = new Error("proof failed");
    const injected = services({ proofError: failure });
    const [handler] = createRuntimeActionHandlers(injected);

    await expect(handler.handle(context())).rejects.toBe(failure);
    expect(
      injected.runRuntimeStack.mock.calls.map(([call]) => call.command),
    ).toEqual(["run", "stop"]);
  });

  it("preserves the compatibility default until an explicit stop", async () => {
    const injected = services({ mode: "keep-until-stop" });
    const [handler] = createRuntimeActionHandlers(injected);
    const result = await handler.handle(context());

    expect(injected.runRuntimeStack).toHaveBeenCalledOnce();
    expect(result.data.lifecycle.runtimeState).toBe("running");
  });
  it("discards after an explicitly opted-in run and reports removed rather than preserved data", async () => {
    const injected = services({ mode: "discard-after-run" });
    const [handler] = createRuntimeActionHandlers(injected);
    const result = await handler.handle(context());
    expect(
      injected.runRuntimeStack.mock.calls.map(([call]) => call.command),
    ).toEqual(["run", "discard"]);
    expect(result.data.lifecycle).toMatchObject({
      runtimeState: "removed",
      dataState: "removed",
    });
    expect(result.render("normal")).toContain("data removed");
    expect(result.render("normal")).not.toContain("data preserved");
  });
  it("discards admitted runtime after a failed proof without changing the original failure", async () => {
    const failure = new Error("proof failed");
    const injected = services({
      mode: "discard-after-run",
      proofError: failure,
    });
    const [handler] = createRuntimeActionHandlers(injected);
    await expect(handler.handle(context())).rejects.toBe(failure);
    expect(
      injected.runRuntimeStack.mock.calls.map(([call]) => call.command),
    ).toEqual(["run", "discard"]);
  });
});

describe("reset next step", () => {
  const reset = async (options) => {
    const injected = services({ mode: "keep-until-stop", ...options });
    const [handler] = createRuntimeActionHandlers(injected);
    const result = await handler.handle({ ...context(), command: "reset" });
    const output = result.render("normal");
    return { injected, result, lastLine: output.split("\n").at(-1), output };
  };

  it("names run with the number of waiting candidate migrations in the terminal and JSON", async () => {
    for (const { candidates, readiness, expected } of [
      {
        candidates: 1,
        readiness: launchReadiness,
        expected:
          "Next: 1 candidate migration is waiting; run rehearsal run to rehearse it, or rehearsal open or rehearsal verify.",
      },
      {
        candidates: 14,
        readiness: launchReadiness,
        expected:
          "Next: 14 candidate migrations are waiting; run rehearsal run to rehearse them, or rehearsal open or rehearsal verify.",
      },
      {
        candidates: 14,
        readiness: null,
        expected:
          "Next: 14 candidate migrations are waiting; run rehearsal run to rehearse them, or rehearsal verify. No application launch is configured.",
      },
    ]) {
      const { injected, result, lastLine } = await reset({
        candidates,
        readiness,
      });
      expect(lastLine).toBe(expected);
      expect(result.data.nextAction).toBe(expected);
      expect(injected.readFollowup).toHaveBeenCalledOnce();
      expect(injected.readFollowup).toHaveBeenCalledWith(
        "reset",
        context().planOptions,
      );
    }
  });

  it("keeps the open or verify hint when no candidates are waiting or they cannot be read", async () => {
    for (const options of [
      { candidates: 0 },
      { candidateError: new Error("migration history unreadable") },
    ]) {
      for (const [readiness, expected] of [
        [launchReadiness, "Next: run rehearsal open or rehearsal verify."],
        [
          null,
          "Next: run rehearsal verify or inspect the local database; no application launch is configured.",
        ],
      ]) {
        const { result, lastLine, output } = await reset({
          ...options,
          readiness,
        });
        expect(lastLine).toBe(expected);
        expect(result.data.nextAction).toBe(expected);
        expect(result.data.action).toBe("reset");
        expect(output).not.toContain("rehearsal run");
      }
    }
  });

  it("adds a JSON next step only after a reset", async () => {
    for (const command of ["run", "start", "migrate", "verify", "stop"]) {
      const injected = services({ mode: "keep-until-stop", candidates: 3 });
      const [handler] = createRuntimeActionHandlers(injected);
      const result = await handler.handle({ ...context(), command });
      expect(injected.readFollowup).toHaveBeenCalledWith(
        command,
        context().planOptions,
      );
      expect(result.data).not.toHaveProperty("nextAction");
      expect(result.render("normal")).not.toContain("waiting");
    }
  });
});

describe("status next step", () => {
  const status = async (followup) => {
    const injected = services({ mode: "keep-until-stop" });
    if (followup instanceof Error)
      injected.readFollowup.mockRejectedValue(followup);
    else injected.readFollowup.mockResolvedValue({ status: followup });
    const [handler] = createRuntimeActionHandlers(injected);
    const result = await handler.handle({ ...context(), command: "status" });
    return { result, output: result.render("normal") };
  };
  const generic = "Next: run rehearsal verify, reset, stop, or discard.";

  it("leads back to the file the last run stopped on", async () => {
    const { result, output } = await status({
      applied: [],
      failedMigration: {
        location: "002_require_description.sql at statement 1",
        filename: "002_require_description.sql",
        changed: false,
      },
    });
    expect(output.split("\n").at(-1)).toBe(
      "Next: fix 002_require_description.sql at statement 1, then run rehearsal run again. Or run rehearsal verify, reset, stop, or discard.",
    );
    expect(result.data).not.toHaveProperty("nextAction");
  });

  it("points to rehearsing the change once the failed file has changed", async () => {
    const { output } = await status({
      applied: [],
      failedMigration: {
        location: "002_require_description.sql at statement 1",
        filename: "002_require_description.sql",
        changed: true,
      },
    });
    expect(output.split("\n").at(-1)).toBe(
      "Next: the last run stopped on 002_require_description.sql, which has changed since. Run rehearsal run to rehearse your change, or rehearsal verify, reset, stop, or discard.",
    );
  });

  it("names candidates the current sandbox already holds", async () => {
    for (const [applied, expected] of [
      [
        ["001_add_widgets.sql"],
        "Already applied to the current sandbox: 001_add_widgets.sql. rehearsal run restores the baseline and rehearses it again.",
      ],
      [
        ["a.sql", "b.sql", "c.sql"],
        "Already applied to the current sandbox: a.sql, b.sql and c.sql. rehearsal run restores the baseline and rehearses them again.",
      ],
    ]) {
      const { output } = await status({ applied, failedMigration: null });
      expect(output).toContain(`${expected}\n\n${generic}`);
    }
  });

  it("keeps the generic step when there is nothing to add or it cannot be read", async () => {
    for (const followup of [
      { applied: [], failedMigration: null },
      new Error("result unreadable"),
    ]) {
      const { output } = await status(followup);
      expect(output.split("\n").at(-1)).toBe(generic);
      expect(output).not.toContain("Already applied");
    }
  });
});
