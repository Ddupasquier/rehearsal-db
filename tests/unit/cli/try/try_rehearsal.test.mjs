import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";
import {
  QUALIFIED_SQLITE_VERSIONS,
  SQLITE_RUNTIME_REMEDIATION,
} from "../../../../dist/src/targets/sqlite/sqlite_qualification.mjs";
import { SqliteWorkerFailure } from "../../../../dist/src/targets/sqlite/sqlite_worker_process.mjs";
import {
  TRY_NEXT_STEPS,
  checkTryRuntime,
  runTryRehearsal,
} from "../../../../dist/src/cli/try/try_rehearsal.mjs";
import { createTryCommandHandlers } from "../../../../dist/src/cli/commands/try_command_handlers.mjs";
import { materializeTrySample } from "../../../../dist/src/cli/try/try_sample.mjs";

const parents = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const parent of parents.splice(0))
    await rm(parent, { recursive: true, force: true });
});
const temporaryParent = async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "try-run-")));
  parents.push(parent);
  return parent;
};
const refusal = (promise) =>
  promise.then(
    () => {
      throw new Error("Expected a refusal.");
    },
    (error) => error,
  );
const mustNotRun = (name) => () => {
  throw new Error(`${name} must not run`);
};

describe("rehearsal try runtime check", () => {
  it("refuses an unqualified SQLite with the detected versions and what to install", async () => {
    const error = await refusal(
      checkTryRuntime({
        platform: "darwin",
        versions: { node: "22.21.1", sqlite: "3.50.4" },
        probeSqlite: async () => {
          throw new SqliteWorkerFailure("backend-unavailable");
        },
        lsofAvailable: mustNotRun("lsof"),
      }),
    );
    expect(error).toBeInstanceOf(RehearsalError);
    expect(error).toMatchObject({
      category: "runtime_dependency_failure",
      code: "SQLITE_BACKEND_UNAVAILABLE",
      exitCode: 9,
      refused: "rehearsal try created no sample folder or database.",
    });
    expect(error.message).toBe(
      "Node.js 22.21.1 bundles SQLite 3.50.4, which Rehearsal has not qualified for SQLite rehearsals.",
    );
    expect(error.suggestions[0]).toBe(SQLITE_RUNTIME_REMEDIATION);
    for (const version of QUALIFIED_SQLITE_VERSIONS)
      expect(error.suggestions[0]).toContain(version);
    expect(error.suggestions[1]).toBe(
      "Then run npx @rehearsal-db/core try again.",
    );
  });

  it("names the missing SQLite APIs when the version is qualified but the binding is not", async () => {
    const error = await refusal(
      checkTryRuntime({
        platform: "darwin",
        versions: { node: "24.0.0", sqlite: QUALIFIED_SQLITE_VERSIONS[0] },
        probeSqlite: async () => {
          throw new SqliteWorkerFailure("backend-unavailable");
        },
        lsofAvailable: mustNotRun("lsof"),
      }),
    );
    expect(error.message).toContain(
      "without the SQLite authorizer, defensive-mode or backup API",
    );
  });

  it("refuses native Windows before any probe and points to WSL", async () => {
    const error = await refusal(
      checkTryRuntime({
        platform: "win32",
        probeSqlite: mustNotRun("SQLite probe"),
        lsofAvailable: mustNotRun("lsof"),
      }),
    );
    expect(error).toMatchObject({
      category: "unsafe_environment",
      code: "HOST_PLATFORM_UNSUPPORTED",
      actual: "windows",
      exitCode: 3,
    });
    expect(error.suggestions[0]).toContain("wsl --install -d Ubuntu");
    expect(error.suggestions[0]).toContain("npx @rehearsal-db/core try");
    expect(error.suggestions[1]).toBe(SQLITE_RUNTIME_REMEDIATION);
  });

  it("refuses an unconfirmed probe and a missing lsof", async () => {
    await expect(
      checkTryRuntime({
        platform: "darwin",
        versions: { node: "24.0.0", sqlite: QUALIFIED_SQLITE_VERSIONS[0] },
        probeSqlite: async () => {
          throw new SqliteWorkerFailure("memory-observation");
        },
        lsofAvailable: mustNotRun("lsof"),
      }),
    ).rejects.toMatchObject({
      code: "SQLITE_WORKER_MEMORY_OBSERVATION_FAILED",
      suggestions: [expect.stringContaining("ps tool")],
    });
    await expect(
      checkTryRuntime({
        platform: "darwin",
        probeSqlite: async () => undefined,
        lsofAvailable: () => false,
      }),
    ).rejects.toMatchObject({
      code: "SQLITE_OPEN_HANDLE_INSPECTOR_UNAVAILABLE",
      message: expect.stringContaining("rehearsal try needs /usr/sbin/lsof"),
      suggestions: [
        "macOS includes /usr/sbin/lsof; check that /usr/sbin/lsof -v runs, then run npx @rehearsal-db/core try again.",
      ],
    });
    await expect(
      checkTryRuntime({
        platform: "darwin",
        probeSqlite: async () => undefined,
        lsofAvailable: () => true,
      }),
    ).resolves.toBeUndefined();
  });
});

const PASSED = "✓ Rehearsed 1 migration · proof passed (node proof.mjs) · 1.0s";
const FAILED =
  "✗ Proof failed (node proof.mjs, exit 1) · details in .rehearsal/results/20261205T120000Z-run-1a2b3c4d.json";
const DIGEST = "a".repeat(64);
/** What `run` prints about the paused sample sandbox; shown only when the sample is kept. */
const PAUSED_ADVICE =
  "The SQLite sandbox file was paused with local changes preserved. Run rehearsal start to enable it again.";

/** Stands in for the package CLI; records each request it receives. */
const fakeCli = ({ run = "pass", candidateSha256, during = {} } = {}) => {
  const calls = [];
  const cli = async (args, { cwd, env, onStdout, onStderr }) => {
    calls.push({ args, cwd, env });
    const command = args[0];
    await during[command]?.();
    if (command === "baseline") {
      onStdout(
        "Activated private SQLite baseline sqlite-test: 12 rows, 3 tables.\n",
      );
      return { exitCode: during.baseline ? 130 : 0, stdout: "" };
    }
    if (command === "candidates") {
      const filename = "20260102000000_add_loan_due_dates.sql";
      const sha256 =
        candidateSha256 ??
        createHash("sha256")
          .update(await readFile(join(cwd, "migrations", filename)))
          .digest("hex");
      const stdout = JSON.stringify({
        data: {
          candidateSha256: DIGEST,
          candidates: [{ filename, sha256 }],
        },
      });
      onStdout(stdout);
      return { exitCode: 0, stdout };
    }
    if (command === "run" && run === "pass") {
      onStdout(
        `Application proof passed: node proof.mjs\n\n${PAUSED_ADVICE}\n\n${PASSED}\n`,
      );
      return { exitCode: 0, stdout: "" };
    }
    if (command === "run") {
      onStderr(
        `Rehearsal stopped: The configured application proof did not pass.\n\n${FAILED}\n`,
      );
      return { exitCode: 8, stdout: "" };
    }
    throw new Error(`Unexpected CLI request: ${args.join(" ")}`);
  };
  return { calls, cli };
};

const startTry = async (options = {}) => {
  const temporaryDirectory = await temporaryParent();
  const output = [];
  const signals = new EventEmitter();
  const { calls, cli } = fakeCli(
    typeof options.cli === "function" ? options.cli(signals) : options.cli,
  );
  const exitCode = await runTryRehearsal({
    keep: options.keep ?? false,
    temporaryDirectory,
    checkRuntime: async () => undefined,
    ...(options.materialize
      ? { materialize: options.materialize(signals) }
      : {}),
    runCli: cli,
    signalTarget: signals,
    write: (line) => output.push(line),
    writeError: (line) => output.push(line),
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    expect(signals.listenerCount(signal)).toBe(0);
  return {
    exitCode,
    output,
    calls,
    temporaryDirectory,
    left: await readdir(temporaryDirectory),
  };
};

describe("rehearsal try", () => {
  it("rehearses the copied sample with its confirmed digest, removes it and ends with the result and next steps", async () => {
    vi.stubEnv("DATABASE_URL", "AMBIENT_VALUE_MUST_NOT_LEAK");
    const { exitCode, output, calls, temporaryDirectory, left } =
      await startTry();
    expect(exitCode).toBe(0);
    expect(left).toEqual([]);
    expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
      ["baseline", "create"],
      ["candidates", "--json"],
      ["run", `--confirm-candidates=${DIGEST}`],
    ]);
    const projectRoot = calls[0].cwd;
    expect(
      projectRoot.startsWith(join(temporaryDirectory, "rehearsal-try-")),
    ).toBe(true);
    expect(basename(projectRoot)).toBe("library");
    for (const { args, cwd, env } of calls) {
      expect(cwd).toBe(projectRoot);
      expect(args.at(-1)).toBe(
        `--config=${join(projectRoot, "rehearsal.config.mjs")}`,
      );
      expect(env.REHEARSAL_USER_STATE_DIRECTORY).toBe(
        join(projectRoot, "..", "state"),
      );
      expect(env.REHEARSAL_UPDATE_CHECK).toBe("off");
      expect(env.DATABASE_URL).toBeUndefined();
    }
    expect(calls[0].args).toEqual(
      expect.arrayContaining([
        "--records=data/library.sqlite",
        "--ledger=rehearsal/sqlite-ledger.json",
      ]),
    );
    expect(output).toContain("Removed the sample folder.");
    expect(output).toContain("    → 20260102000000_add_loan_due_dates.sql");
    expect(output).toContain("    Application proof passed: node proof.mjs");
    expect(output.join("\n")).not.toContain("enable it again");
    expect(output.filter((line) => line.includes(PASSED))).toEqual([PASSED]);
    expect(output.slice(-(TRY_NEXT_STEPS.length + 2))).toEqual([
      PASSED,
      "",
      ...TRY_NEXT_STEPS,
    ]);
    expect(TRY_NEXT_STEPS.join("\n")).toContain("getting-started");
  });

  it("keeps a passing sample with --keep and says where it is", async () => {
    const { exitCode, output, calls, temporaryDirectory, left } =
      await startTry({ keep: true });
    expect(exitCode).toBe(0);
    expect(left).toHaveLength(1);
    const root = join(temporaryDirectory, left[0]);
    expect(output).toContain(`Kept the sample project: ${calls[0].cwd}`);
    expect(output.join("\n")).toContain(`rm -rf '${root}'`);
    expect(output).not.toContain("Removed the sample folder.");
    expect(output.slice(-(TRY_NEXT_STEPS.length + 2))[0]).toBe(PASSED);
    expect(output).toContain(`    ${PAUSED_ADVICE}`);
  });

  it("keeps the sample after a failed run and ends with the run's failure line", async () => {
    const { exitCode, output, calls, temporaryDirectory, left } =
      await startTry({ cli: { run: "fail" } });
    expect(exitCode).toBe(8);
    expect(left).toHaveLength(1);
    expect(output).toContain(
      `The sample folder was kept for inspection: ${calls[0].cwd}`,
    );
    expect(output.join("\n")).toContain(
      `rm -rf '${join(temporaryDirectory, left[0])}'`,
    );
    expect(output.filter((line) => line.includes(FAILED))).toEqual([FAILED]);
    expect(output.at(-1)).toBe(FAILED);
  });

  it("confirms nothing when the pending migration differs from the bundled file", async () => {
    const { exitCode, output, calls, left } = await startTry({
      cli: { candidateSha256: "0".repeat(64) },
    });
    expect(exitCode).toBe(10);
    expect(calls.map(({ args }) => args[0])).toEqual([
      "baseline",
      "candidates",
    ]);
    expect(left).toHaveLength(1);
    expect(output.join("\n")).toContain("try confirmed nothing");
    expect(output.at(-1)).toBe(
      "✗ Rehearsal try stopped before the run · nothing was rehearsed",
    );
  });

  it("waits for the running step after Ctrl+C, starts nothing else and keeps the sample", async () => {
    const { exitCode, output, calls, left } = await startTry({
      cli: (signals) => ({
        during: { baseline: async () => signals.emit("SIGINT") },
      }),
    });
    expect(exitCode).toBe(130);
    expect(calls.map(({ args }) => args[0])).toEqual(["baseline"]);
    expect(left).toHaveLength(1);
    expect(output.join("\n")).toContain(
      "Interrupted. The sample folder was kept:",
    );
  });

  it("starts no command when Ctrl+C arrives while the sample is being copied", async () => {
    const { exitCode, output, calls, left } = await startTry({
      materialize: (signals) => async (options) => {
        const sample = await materializeTrySample(options);
        signals.emit("SIGINT");
        return sample;
      },
    });
    expect(exitCode).toBe(130);
    expect(calls).toEqual([]);
    expect(left).toHaveLength(1);
    expect(output.join("\n")).toContain(
      "Interrupted. The sample folder was kept:",
    );
  });

  it("creates nothing when the runtime check refuses", async () => {
    const temporaryDirectory = await temporaryParent();
    const signals = new EventEmitter();
    const refused = new RehearsalError({
      category: "runtime_dependency_failure",
      code: "SQLITE_BACKEND_UNAVAILABLE",
      message: "refused",
    });
    await expect(
      runTryRehearsal({
        temporaryDirectory,
        checkRuntime: async () => {
          throw refused;
        },
        runCli: mustNotRun("CLI"),
        signalTarget: signals,
        write: mustNotRun("output"),
      }),
    ).rejects.toBe(refused);
    expect(await readdir(temporaryDirectory)).toEqual([]);
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  it.each([
    [{ json: true, configPath: undefined, keep: false }, "--json"],
    [
      { json: false, configPath: "rehearsal.config.mjs", keep: false },
      "--config",
    ],
  ])(
    "refuses %j before checking or creating anything",
    async (flags, option) => {
      const [handler] = createTryCommandHandlers();
      await expect(
        handler.handle({
          command: "try",
          flags,
          planOptions: {},
          guided: false,
        }),
      ).rejects.toMatchObject({
        category: "configuration_invalid",
        message: expect.stringContaining(option),
      });
    },
  );
});
