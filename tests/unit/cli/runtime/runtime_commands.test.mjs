import {
  copyFile,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { serializeRehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";
import {
  createRuntimeCommands,
  parseColimaMemory,
  parseDockerCapacity,
} from "../../../../dist/src/cli/runtime/runtime_commands.mjs";
import { classifyManagerFailure } from "../../../../dist/src/cli/runtime/manager_failure.mjs";
import { parseDockerMemoryUsage } from "../../../../dist/src/cli/runtime/engine_memory.mjs";
import rehearsalFixture from "../../../fixtures/rehearsal-project/rehearsal.config.mjs";
import { renderCliFailureOutput } from "../../../../dist/src/cli/presentation/failure_output.mjs";
import { attachedDatabaseError } from "../../../../dist/src/cli/results/database_error.mjs";
import {
  diagnoseMigrationFailure,
  renderMigrationFailureDiagnostic,
} from "../../../../dist/src/runtime/migrations/migration_failure.mjs";
import {
  renderMigrationLocationFrame,
  renderMigrationProviderErrorFrame,
} from "../../../../dist/src/runtime/migrations/migration_failure_location.mjs";
import {
  applicationArgumentCases,
  invalidApplicationCommandCases,
} from "../../../helpers/application_command_cases.mjs";

const withApplicationProof = async (command, check) => {
  const directory = await mkdtemp(join(tmpdir(), "rehearsal-proof-arguments-"));
  try {
    await writeFile(
      join(directory, "argv.mjs"),
      "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
    );
    await writeFile(
      join(directory, "rehearsal.config.mjs"),
      `export default ${JSON.stringify({
        ...rehearsalFixture,
        application: {
          ...rehearsalFixture.application,
          proofCommand: command,
        },
      })};\n`,
    );
    const commands = createRuntimeCommands({
      packageRoot: directory,
      projectRoot: directory,
      managerPath: join(directory, "unused-manager.mjs"),
      getActivePackageFingerprint: () => undefined,
    });
    await check(() =>
      commands.proveRuntimeStack({
        topology: { dependents: [], targets: [{}] },
        planOptions: { projectRoot: directory },
        environment: {},
      }),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

describe("runtime command diagnostics", () => {
  it.each([
    "SQLITE_WORKER_CLEANUP_UNCONFIRMED",
    "SQLITE_WORKER_DEADLINE",
    "SQLITE_WORKER_CANCELLED",
    "SQLITE_BACKEND_UNAVAILABLE",
  ])(
    "preserves SQLite's %s failure without inspecting a container engine",
    async (code) => {
      const directory = await mkdtemp(
        join(tmpdir(), "sqlite-manager-failure-"),
      );
      try {
        const managerPath = join(directory, "manager.mjs");
        await writeFile(
          managerPath,
          `console.error(${JSON.stringify(code + ": private details withheld")});process.exitCode=1;`,
        );
        await writeFile(
          join(directory, "rehearsal.config.mjs"),
          `export default ${JSON.stringify({ schemaVersion: 1, project: { name: "sqlite-failure" }, runtime: { target: "sqlite", projectId: "sqlite-failure" }, sqlite: { sourceDatabase: "source.sqlite", migrationDirectory: "migrations" }, baseline: { sanitizationPolicy: "policy.json" }, application: { startCommand: "node app.mjs", proofCommand: "node proof.mjs" } })};`,
        );
        const commands = createRuntimeCommands({
          packageRoot: directory,
          projectRoot: directory,
          managerPath,
          getActivePackageFingerprint: () => undefined,
          resolveEngineSelection: () => {
            throw new Error("Docker must not be called");
          },
          inspectEngineCapacity: () => {
            throw new Error("Container capacity must not be called");
          },
        });
        await expect(
          commands.runManager({
            action: "status",
            flags: { json: true, plain: true },
          }),
        ).rejects.toMatchObject({
          code,
          category:
            code === "SQLITE_WORKER_CLEANUP_UNCONFIRMED"
              ? "unsafe_environment"
              : code === "SQLITE_BACKEND_UNAVAILABLE"
                ? "runtime_dependency_failure"
                : "migration_verification_failure",
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
  it.each(applicationArgumentCases)(
    "preserves $name in application proofs without a shell",
    async ({ source, args }) => {
      await withApplicationProof(
        `"${process.execPath}" argv.mjs ${source}`,
        async (run) => {
          const result = await run();
          expect(JSON.parse(result.applicationProof.output)).toEqual(args);
        },
      );
    },
  );

  it.each(invalidApplicationCommandCases)(
    "rejects $name before application proofs",
    async ({ source, error }) => {
      await withApplicationProof(source, async (run) => {
        await expect(run()).rejects.toThrow(
          source.trim()
            ? `Application proof command ${error === "empty" ? "is empty." : "contains an unmatched quote."}`
            : "config.application.proofCommand must be a non-empty string.",
        );
      });
    },
  );

  it("returns validated structured runtime state without parsing human prose", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rehearsal-status-"));
    const managerPath = join(directory, "manager.mjs");
    await writeFile(
      managerPath,
      `if(process.env.REHEARSAL_DOCKER_CONTEXT !== 'fixture-local' || process.env.REHEARSAL_DOCKER_IDENTITY !== '${"a".repeat(64)}' || process.env.DOCKER_CONFIG !== ${JSON.stringify(directory)})process.exit(43);\nconsole.log(JSON.stringify({
        schemaVersion: 1,
        state: "running",
        reason: null,
        runtimeTarget: "supabase",
        projectId: "fixture-rehearsal",
        verifiedRuntimeAvailable: true,
        migrationFailureKept: false,
        endpoint: { kind: "http", url: "http://127.0.0.1:54321" },
        baselineGenerationId: "baseline-example",
        candidateSha256: "${"a".repeat(64)}",
        candidates: []
      }));\n`,
    );

    try {
      await copyFile(
        join(
          process.cwd(),
          "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
        ),
        join(directory, "rehearsal.config.mjs"),
      );
      const commands = createRuntimeCommands({
        packageRoot: directory,
        projectRoot: directory,
        managerPath,
        getActivePackageFingerprint: () => null,
        resolveEngineSelection: () => ({
          context: "fixture-local",
          endpoint: "unix:///fixture.sock",
          identity: "a".repeat(64),
          selectionSource: "default-context",
          dockerConfig: directory,
        }),
      });
      const receipt = await commands.runManager({
        action: "status",
        flags: { json: true, plain: true },
        configPath: "rehearsal.config.mjs",
      });

      expect(receipt.runtimeStatus).toMatchObject({
        state: "running",
        runtimeTarget: "supabase",
        endpoint: { kind: "http", url: "http://127.0.0.1:54321" },
      });
      expect(receipt.output).toContain(
        "Local Rehearsal Supabase: running at http://127.0.0.1:54321",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves Electron Node mode for its nested runtime manager", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rehearsal-electron-node-"));
    const managerPath = join(directory, "manager.mjs");
    const previousElectronMode = process.env.ELECTRON_RUN_AS_NODE;
    await writeFile(
      managerPath,
      `if (process.env.ELECTRON_RUN_AS_NODE !== "1") process.exit(42);\nconsole.log(JSON.stringify({ schemaVersion: 1, state: "stopped", reason: "runtime_not_running", runtimeTarget: "postgresql", projectId: "fixture-rehearsal", verifiedRuntimeAvailable: true, migrationFailureKept: false, endpoint: null, baselineGenerationId: "20261010T120000Z-example", candidateSha256: "${"a".repeat(64)}", candidates: [] }));\n`,
    );

    try {
      process.env.ELECTRON_RUN_AS_NODE = "1";
      await copyFile(
        join(
          process.cwd(),
          "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
        ),
        join(directory, "rehearsal.config.mjs"),
      );
      const commands = createRuntimeCommands({
        packageRoot: directory,
        projectRoot: directory,
        managerPath,
        getActivePackageFingerprint: () => null,
        resolveEngineSelection: () => ({
          context: "fixture-local",
          endpoint: "unix:///fixture.sock",
          identity: "a".repeat(64),
          selectionSource: "default-context",
        }),
      });
      const receipt = await commands.runManager({
        action: "status",
        flags: { json: true, plain: true },
        configPath: "rehearsal.config.mjs",
      });

      expect(receipt.runtimeStatus).toMatchObject({
        state: "stopped",
        runtimeTarget: "postgresql",
      });
    } finally {
      if (previousElectronMode === undefined) {
        delete process.env.ELECTRON_RUN_AS_NODE;
      } else {
        process.env.ELECTRON_RUN_AS_NODE = previousElectronMode;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("classifies container startup failures as runtime dependencies before migrations", () => {
    expect(
      classifyManagerFailure({
        action: "run",
        output:
          "migration reset failed: supabase_studio_fixture container is not ready: starting",
        inferredCategory: "migration_verification_failure",
      }),
    ).toBe("runtime_dependency_failure");
    expect(
      classifyManagerFailure({
        action: "start",
        output:
          "Error: Supabase startup failed (exit 1).\nReported startup evidence: unknown.",
        inferredCategory: "migration_candidate_failure",
      }),
    ).toBe("runtime_dependency_failure");
  });

  it("keeps genuine candidate failures in the migration category", () => {
    expect(
      classifyManagerFailure({
        action: "run",
        output: "applyMigration failed for candidate migration",
        inferredCategory: "internal_failure",
      }),
    ).toBe("migration_candidate_failure");
    expect(
      classifyManagerFailure({
        action: "run",
        output:
          "at applyMigration (...)\nat async migrateRuntimeOperation (...)\nat async withOwnedRuntimeRollback (...)",
        inferredCategory: "baseline_invalid",
      }),
    ).toBe("migration_candidate_failure");
  });

  it("parses safe Docker and Colima capacity summaries", () => {
    expect(parseDockerCapacity("4 4094013440 28 35\n")).toEqual({
      cpus: 4,
      memoryBytes: 4094013440,
      runningContainers: 28,
      containers: 35,
    });
    expect(
      parseColimaMemory(`
        total used free shared buff/cache available
Mem: 4094013440 3504373760 147013632 336617472 970944512 589639680
Swap: 0 0 0
      `),
    ).toEqual({
      totalBytes: 4094013440,
      availableBytes: 589639680,
    });
  });

  it.each([
    ["health", "supabase_studio_fixture container is not ready: starting"],
    [
      "port",
      "Error: PostgreSQL startup failed (exit 1).\nReported startup evidence: port_unavailable.",
    ],
  ])(
    "returns actionable %s diagnostics for a failed container startup",
    async (kind, output) => {
      const directory = await mkdtemp(join(tmpdir(), "rehearsal-diagnostics-"));
      const managerPath = join(directory, "manager.mjs");
      await writeFile(
        managerPath,
        `console.error(${JSON.stringify(output)});\nprocess.exit(1);\n`,
      );

      try {
        await copyFile(
          join(
            process.cwd(),
            "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
          ),
          join(directory, "rehearsal.config.mjs"),
        );
        const commands = createRuntimeCommands({
          packageRoot: directory,
          projectRoot: directory,
          managerPath,
          getActivePackageFingerprint: () => null,
          resolveEngineSelection: () => ({
            context: "fixture-local",
            endpoint: "unix:///fixture.sock",
            identity: "a".repeat(64),
            selectionSource: "default-context",
          }),
          inspectEngineCapacity: (reviewed) => {
            expect(reviewed).toMatchObject({
              context: "fixture-local",
              endpoint: "unix:///fixture.sock",
              identity: "a".repeat(64),
            });
            return undefined;
          },
        });
        let failure;
        try {
          await commands.runManager({
            action: "run",
            flags: { json: true, plain: true },
            configPath: "rehearsal.config.mjs",
          });
        } catch (error) {
          failure = error;
        }

        expect(failure?.category).toBe("runtime_dependency_failure");
        expect(failure?.code).toBe("MANAGER_RUN_FAILED");
        if (kind === "health") {
          expect(failure?.suggestions.join(" ")).toContain(
            "If startup evidence confirms a resource shortage",
          );
        } else {
          expect(failure?.suggestions.join(" ")).toContain(
            "runtime.databasePort",
          );
          expect(failure?.suggestions.join(" ")).toContain(
            "netsh interface ipv4 show excludedportrange protocol=tcp",
          );
          expect(failure?.suggestions.join(" ")).not.toMatch(
            /increase.*capacity|docker stats|memory/iu,
          );
          expect(failure?.context).not.toHaveProperty("engineCapacity");
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});

describe("low engine memory hint", () => {
  it("sums the used side of docker stats memory lines", () => {
    expect(parseDockerMemoryUsage("")).toBe(0);
    expect(
      parseDockerMemoryUsage("466.5MiB / 7.75GiB\n1.5GiB / 7.75GiB\n"),
    ).toBe(Math.round(466.5 * 1024 ** 2 + 1.5 * 1024 ** 3));
    expect(parseDockerMemoryUsage("12kB / 1GB\n0B / 0B\n")).toBe(12_000);
    expect(parseDockerMemoryUsage("-- / --\n")).toBeNull();
  });

  const failStartup = async (target, freeMemoryBytes) => {
    const directory = await mkdtemp(join(tmpdir(), "rehearsal-low-memory-"));
    const managerPath = join(directory, "manager.mjs");
    await writeFile(
      managerPath,
      `console.error(${JSON.stringify("Error: Supabase startup failed (exit 1).\nReported startup evidence: unknown; provider supplied no recognized safe failure detail.")});\nprocess.exit(1);\n`,
    );
    try {
      const source = await readFile(
        join(
          process.cwd(),
          "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
        ),
        "utf8",
      );
      await writeFile(
        join(directory, "rehearsal.config.mjs"),
        target === "supabase"
          ? source
          : source.replace('target: "supabase"', `target: "${target}"`),
      );
      const commands = createRuntimeCommands({
        packageRoot: directory,
        projectRoot: directory,
        managerPath,
        getActivePackageFingerprint: () => null,
        resolveEngineSelection: () => ({
          context: "fixture-local",
          endpoint: "unix:///fixture.sock",
          identity: "a".repeat(64),
          selectionSource: "default-context",
        }),
        inspectEngineCapacity: () => ({
          engine: "docker-compatible",
          context: "fixture-local",
          cpus: 4,
          memoryBytes: 4094013440,
          runningContainers: 15,
          containers: 15,
          containerMemoryBytes: 4094013440 - freeMemoryBytes,
          freeMemoryBytes,
        }),
      });
      try {
        await commands.runManager({
          action: "run",
          flags: { json: true, plain: true },
          configPath: "rehearsal.config.mjs",
        });
      } catch (error) {
        return error;
      }
      throw new Error("The failing manager unexpectedly succeeded.");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };

  it("flags low engine memory when a Supabase startup fails with under 2 GiB free", async () => {
    const failure = await failStartup("supabase", 600 * 1024 ** 2);
    expect(failure.context.engineCapacity).toMatchObject({
      freeMemoryBytes: 600 * 1024 ** 2,
      lowEngineMemory: true,
    });
    expect(failure.suggestions.join(" ")).toContain(
      "Low engine memory: about 0.6 GiB of 3.8 GiB was free with 15 containers running",
    );
  });

  it("does not flag memory at or above 2 GiB free", async () => {
    const failure = await failStartup("supabase", 2 * 1024 ** 3);
    expect(failure.context.engineCapacity.lowEngineMemory).toBe(false);
    expect(failure.suggestions.join(" ")).not.toContain("Low engine memory");
  });
});

describe("failed application proof output", () => {
  const failingProof = async (topologyFor, check, proofCommand, extra = {}) => {
    const directory = await mkdtemp(join(tmpdir(), "rehearsal-proof-failure-"));
    try {
      await writeFile(
        join(directory, "fail.mjs"),
        [
          'console.log("connecting to postgresql://app:s3cret@127.0.0.1:54322/app");',
          'console.error("AssertionError: expected paid to equal open");',
          "process.exitCode = 3;",
        ].join("\n"),
      );
      await writeFile(
        join(directory, "rehearsal.config.mjs"),
        `export default ${JSON.stringify({
          ...rehearsalFixture,
          application: {
            ...rehearsalFixture.application,
            proofCommand: proofCommand ?? `"${process.execPath}" fail.mjs`,
            ...extra,
          },
        })};\n`,
      );
      const commands = createRuntimeCommands({
        packageRoot: directory,
        projectRoot: directory,
        managerPath: join(directory, "unused-manager.mjs"),
        getActivePackageFingerprint: () => undefined,
      });
      const error = await commands
        .proveRuntimeStack({
          topology: topologyFor(directory),
          planOptions: { projectRoot: directory },
          environment: {},
        })
        .then(
          () => null,
          (failure) => failure,
        );
      expect(error).toMatchObject({
        category: "application_proof_failure",
        code: "PROJECT_COMMAND_FAILED",
      });
      await check(error, directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
  const topology =
    (run = "stop-after-run") =>
    (directory) => ({
      projectRoot: directory,
      dependents: [],
      targets: [{}],
      primary: {
        paths: { artifactDirectory: join(directory, ".rehearsal") },
        config: { lifecycle: { run } },
      },
    });

  it("saves the masked output privately and points to it and to open", async () => {
    await failingProof(topology(), async (error, directory) => {
      const location = error.context.proof.outputFile;
      expect(location).toMatch(
        /^\.rehearsal\/results\/\d{8}T\d{6}Z-proof-[a-f0-9]{8}\.log$/u,
      );
      expect(error.context.proof).toMatchObject({
        kind: "application",
        target: "primary",
        exitCode: 3,
      });
      expect(error.actual).toBe(
        `exit 3; stdout 58 bytes; stderr 44 bytes; output saved privately in ${location}`,
      );
      expect(error.suggestions).toEqual([
        `Read the application proof's output in ${location}; connection strings, tokens and keys are masked.`,
        'If this proof\'s output is safe to show, set `application.proofOutput` to `"print-tail"` to print its last lines here.',
        "Inspect the migrated sandbox with `npx @rehearsal-db/core open`; it keeps the applied migrations and starts your application.",
        "Fix the failure, then rehearse again with `npx @rehearsal-db/core run`.",
      ]);
      const path = join(directory, location);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const saved = await readFile(path, "utf8");
      expect(saved).toContain("AssertionError: expected paid to equal open");
      expect(saved).toContain("[REDACTED_CONNECTION_STRING]");
      expect(saved).not.toContain("s3cret");
    });
  });

  it("does not suggest open after the run discarded the sandbox", async () => {
    await failingProof(topology("discard-after-run"), async (error) => {
      expect(error.suggestions).toHaveLength(3);
      expect(error.suggestions.join("\n")).not.toContain("core open");
    });
  });

  it("prints the masked tail when the project opts in", async () => {
    await failingProof(
      topology(),
      async (error) => {
        expect(error.suggestions.join("\n")).not.toContain("proofOutput");
        expect(error.context.proof.outputFile).toMatch(/-proof-/u);
        const { text } = renderCliFailureOutput(error, ["run"]);
        expect(text).toContain(
          [
            "Proof output (connection strings, tokens and keys masked):",
            "  stderr (44 bytes):",
            "    AssertionError: expected paid to equal open",
            "  stdout (58 bytes):",
            "    connecting to [REDACTED_CONNECTION_STRING]",
          ].join("\n"),
        );
        expect(text).not.toContain("s3cret");
        expect(
          renderCliFailureOutput(error, ["run", "--json"]).text,
        ).not.toContain("Proof output");
      },
      undefined,
      { proofOutput: "print-tail" },
    );
  });

  it("withholds output it cannot save and says why", async () => {
    await failingProof(
      (directory) => ({
        ...topology()(directory),
        primary: {
          paths: { artifactDirectory: join(directory, "artifacts") },
          config: { lifecycle: { run: "stop-after-run" } },
        },
      }),
      async (error, directory) => {
        expect(error.context.proof.outputFile).toBeNull();
        expect(error.actual).toMatch(/; output withheld$/u);
        expect(error.suggestions[0]).toMatch(
          /^The application proof's output was not saved \(Run results stay inside a directory named \.rehearsal; nothing was written\); run the command yourself/u,
        );
        await expect(stat(join(directory, "artifacts"))).rejects.toThrow();
      },
    );
  });

  it("saves nothing when the command could not start", async () => {
    await failingProof(
      topology(),
      async (error, directory) => {
        expect(error.actual).toMatch(/^command could not start/u);
        expect(error.context.proof).not.toHaveProperty("outputFile");
        expect(error.suggestions).toEqual([
          "Check that the command is installed and runs from the project directory, then try again.",
        ]);
        await expect(stat(join(directory, ".rehearsal"))).rejects.toThrow();
      },
      "rehearsal-missing-proof-command-for-test",
    );
  });
});

it.each(["valid", "foreign", "duplicate", "invalid"])(
  "preserves closed host native origin and %s observation through failed manager serialization",
  async (observationMode) => {
    const directory = await mkdtemp(
      join(tmpdir(), "rehearsal-native-failure-"),
    );
    const managerPath = join(directory, "manager.mjs");
    const moduleUrl = pathToFileURL(
      join(
        process.cwd(),
        "dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs",
      ),
    ).href;
    const observationModuleUrl = pathToFileURL(
      join(
        process.cwd(),
        "dist/src/targets/native/knex/knex_worker_observation.mjs",
      ),
    ).href;
    await writeFile(
      managerPath,
      `import {markKnexFailure,renderKnexFailureFrame} from ${JSON.stringify(moduleUrl)};
import {createKnexWorkerFailureObservation,renderKnexWorkerFailureObservation,KNEX_WORKER_FAILURE_OBSERVATION_PREFIX} from ${JSON.stringify(observationModuleUrl)};
const original=markKnexFailure(new Error('PRIVATE_SQL_PASSWORD_PATH'),{phase:'application',stage:'sql',reason:'execution-unconfirmed'});
const wrapped=markKnexFailure(new AggregateError([original]),{phase:'application',stage:'cleanup',reason:'cleanup-unconfirmed'});
console.error(renderKnexFailureFrame(wrapped,process.env.REHEARSAL_NATIVE_FAILURE_NONCE));
const observation=createKnexWorkerFailureObservation();observation.host.result=1;
const mode=${JSON.stringify(observationMode)}, nonce=mode==='foreign'?'b'.repeat(64):process.env.REHEARSAL_NATIVE_FAILURE_NONCE;
let frame=renderKnexWorkerFailureObservation(observation,nonce);
if(mode==='invalid')frame=KNEX_WORKER_FAILURE_OBSERVATION_PREFIX+JSON.stringify({nonce,observation:{...observation,raw:'PRIVATE_SQL_PASSWORD_PATH'}});
console.error(frame);if(mode==='duplicate')console.error(frame);
console.error('Error: The runtime operation failed and its owned runtime could not be removed automatically.');process.exitCode=1;`,
    );
    try {
      await copyFile(
        join(
          process.cwd(),
          "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
        ),
        join(directory, "rehearsal.config.mjs"),
      );
      const commands = createRuntimeCommands({
        packageRoot: directory,
        projectRoot: directory,
        managerPath,
        getActivePackageFingerprint: () => null,
        resolveEngineSelection: () => ({
          context: "fixture-local",
          endpoint: "unix:///fixture.sock",
          identity: "a".repeat(64),
          selectionSource: "default-context",
          dockerConfig: directory,
        }),
      });
      let failure;
      try {
        await commands.runManager({
          action: "migrate",
          flags: { json: true, plain: true },
          configPath: "rehearsal.config.mjs",
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeDefined();
      const serialized = serializeRehearsalError(failure);
      expect(failure.exitCode).toBe(6);
      expect(serialized.error).toMatchObject({
        category: "migration_candidate_failure",
        code: "MANAGER_MIGRATE_FAILED",
        context: {
          action: "migrate",
          nativeFailure: {
            schemaVersion: 1,
            kind: "knex-native-failure",
            primary: {
              phase: "application",
              stage: "sql",
              reason: "execution-unconfirmed",
            },
            cleanup: {
              phase: "application",
              stage: "cleanup",
              reason: "cleanup-unconfirmed",
            },
          },
        },
      });
      expect(serialized.error.actual).toContain(
        "original cause could not be safely summarized",
      );
      if (observationMode === "valid")
        expect(
          serialized.error.context.knexWorkerFailureObservation,
        ).toMatchObject({
          schemaVersion: 1,
          scope: "diagnostic-only",
          host: { result: 1 },
        });
      else
        expect(
          serialized.error.context.knexWorkerFailureObservation,
        ).toBeUndefined();
      expect(JSON.stringify(serialized)).not.toMatch(
        /PRIVATE_SQL_PASSWORD_PATH|Rehearsal native failure:|Knex isolated worker failure observation:|"nonce"/,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("names the project folder to share when the Docker engine cannot see the Knex worker's mounts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rehearsal-unshared-"));
  const managerPath = join(directory, "manager.mjs");
  const moduleUrl = pathToFileURL(
    join(
      process.cwd(),
      "dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs",
    ),
  ).href;
  await writeFile(
    managerPath,
    `import {markKnexFailure,renderKnexFailureFrame} from ${JSON.stringify(moduleUrl)};
const refused=markKnexFailure(new Error('refused'),{phase:'worker',stage:'worker-create',reason:'engine-folder-unshared'});
console.error(renderKnexFailureFrame(refused,process.env.REHEARSAL_NATIVE_FAILURE_NONCE));
console.error('Error: Isolated Knex worker execution or cleanup could not be verified; private output is withheld and the data volume is retained.');process.exitCode=1;`,
  );
  try {
    await copyFile(
      join(
        process.cwd(),
        "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
      ),
      join(directory, "rehearsal.config.mjs"),
    );
    const commands = createRuntimeCommands({
      packageRoot: directory,
      projectRoot: directory,
      managerPath,
      getActivePackageFingerprint: () => null,
      resolveEngineSelection: () => ({
        context: "fixture-local",
        endpoint: "unix:///fixture.sock",
        identity: "a".repeat(64),
        selectionSource: "default-context",
        dockerConfig: directory,
      }),
    });
    let failure;
    try {
      await commands.runManager({
        action: "migrate",
        flags: { json: true, plain: true },
        configPath: "rehearsal.config.mjs",
      });
    } catch (error) {
      failure = error;
    }
    const { error } = serializeRehearsalError(failure);
    expect(error.context.nativeFailure.primary).toEqual({
      phase: "worker",
      stage: "worker-create",
      reason: "engine-folder-unshared",
    });
    const folder =
      /^The Docker engine cannot see (.+), so the isolated Knex worker could not mount this project's migrations\. No worker was created\.$/u.exec(
        error.message,
      )?.[1];
    expect(folder).toBeTruthy();
    expect(await realpath(folder)).toBe(await realpath(directory));
    expect(error.suggestions[0]).toMatch(
      new RegExp(
        `^Share ${folder.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} with the Docker engine, then run the command again\\. On Colima, add it to the mounts list`,
        "u",
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("failed migration naming", () => {
  const failed = "20261208230000_account_data_deletion.sql";
  const confirmed = [
    { filename: "20261201000000_create_accounts.sql", sha256: "a".repeat(64) },
    { filename: failed, sha256: "b".repeat(64) },
  ];
  const failMigration = async ({
    verbosity = "normal",
    candidates = confirmed,
    location = true,
  } = {}) => {
    const directory = await mkdtemp(join(tmpdir(), "rehearsal-failed-file-"));
    const lines = [
      "The confirmed candidate Supabase migration failed (exit 1; stderr 2067 bytes). SQL and provider output are withheld.",
      renderMigrationFailureDiagnostic(
        diagnoseMigrationFailure({
          provider: "supabase",
          stderr: 'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
        }),
      ),
      ...(location
        ? [
            renderMigrationLocationFrame({
              schemaVersion: 1,
              filename: failed,
              statement: 1,
              line: null,
            }),
          ]
        : []),
    ];
    const providerError = renderMigrationProviderErrorFrame({
      schemaVersion: 1,
      message: 'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
      token: "SELEC",
    });
    await writeFile(
      join(directory, "manager.mjs"),
      `const lines = ${JSON.stringify(lines)};
if (process.env.REHEARSAL_DEBUG_PROVIDER_ERRORS === "1") lines.push(${JSON.stringify(providerError)});
console.error("Error: " + lines.join("\\n"));
process.exit(1);
`,
    );
    await copyFile(
      join(
        process.cwd(),
        "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
      ),
      join(directory, "rehearsal.config.mjs"),
    );
    try {
      await createRuntimeCommands({
        packageRoot: directory,
        projectRoot: directory,
        managerPath: join(directory, "manager.mjs"),
        getActivePackageFingerprint: () => null,
        resolveEngineSelection: () => ({
          context: "fixture-local",
          endpoint: "unix:///fixture.sock",
          identity: "a".repeat(64),
          selectionSource: "default-context",
        }),
        inspectEngineCapacity: () => undefined,
      }).runManager({
        action: "run",
        flags: { json: true, plain: true, verbosity },
        configPath: "rehearsal.config.mjs",
        ...(candidates ? { candidates } : {}),
      });
    } catch (error) {
      return error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    throw new Error("The manager was expected to fail.");
  };

  it("names the file, its position and statement, and says what to fix", async () => {
    const failure = await failMigration();
    expect(failure.category).toBe("migration_candidate_failure");
    expect(failure.message).toBe(
      `${failed} failed at statement 1 (migration 2 of 2 for primary). The database reported a SQL syntax error.`,
    );
    expect(failure.context.failedMigration).toEqual({
      target: "primary",
      filename: failed,
      sha256: "b".repeat(64),
      position: 2,
      count: 2,
      statement: 1,
      line: null,
    });
    expect(failure.suggestions[0]).toBe(
      `Fix ${failed} at statement 1, review the new candidate set with rehearsal candidates, then run rehearsal run again.`,
    );
    expect(failure.refused).toBeUndefined();
    expect(failure.suggestions.join("\n")).not.toContain("rehearsal doctor");
    expect(failure.suggestions.at(-1)).toMatch(/^Run again with --debug /u);
    const human = renderCliFailureOutput(failure, []).text;
    expect(human).not.toContain("Refused:");
    expect(human).not.toContain("Provider error");
  });

  it("keeps the provider's first error line with the failure without printing it", async () => {
    const failure = await failMigration();
    expect(attachedDatabaseError(failure)).toEqual({
      message: 'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
      token: "SELEC",
    });
    for (const argv of [[], ["--json"]])
      expect(renderCliFailureOutput(failure, argv).text).not.toContain("SELEC");
    expect(JSON.stringify(serializeRehearsalError(failure))).not.toContain(
      "SELEC",
    );
  });

  it("shows the provider's first error line and token only with --debug", async () => {
    const failure = await failMigration({ verbosity: "debug" });
    const human = renderCliFailureOutput(failure, ["--debug"]).text;
    expect(human).toContain(
      'Provider error (shown for --debug): ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
    );
    expect(human).toContain("Token at the error position: SELEC");
    expect(failure.suggestions.join("\n")).not.toContain("--debug");
  });

  it("names a file outside the confirmed list without a position", async () => {
    const failure = await failMigration({ candidates: confirmed.slice(0, 1) });
    expect(failure.message).toMatch(
      new RegExp(
        `^${failed} failed at statement 1 \\(candidate for primary\\)\\. `,
      ),
    );
    expect(failure.context.failedMigration).toMatchObject({
      sha256: null,
      position: null,
      count: null,
    });
  });

  it("keeps the general message when the manager names no file", async () => {
    const failure = await failMigration({ location: false });
    expect(failure.message).toBe(
      "The local Rehearsal run operation did not complete. The database reported a SQL syntax error.",
    );
    expect(failure.context).not.toHaveProperty("failedMigration");
    expect(failure.refused).toBeUndefined();
  });
});

describe("a migration stopped at its time budget", () => {
  const slow = "20261228000000_backfill_totals.sql";
  const confirmed = [
    { filename: "20261201000000_create_accounts.sql", sha256: "a".repeat(64) },
    { filename: slow, sha256: "c".repeat(64) },
  ];
  const dist = (path) =>
    JSON.stringify(pathToFileURL(join(process.cwd(), "dist/src", path)).href);
  /** A manager that fails the way the real one does: an error Node prints uncaught. */
  const managers = {
    mysql: `import { mysqlMigrationBudgetMessage } from ${dist("targets/mysql/mysql_runtime.mjs")};
throw new Error(mysqlMigrationBudgetMessage({ status: "stopped", applied: [], filename: ${JSON.stringify(slow)}, budgetMilliseconds: 120000, partialStateRetained: true }, "candidate"));
`,
    postgresql: `import { renderMigrationTimeBudgetStop } from ${dist("runtime/migrations/migration_time_budget.mjs")};
import { renderMigrationLocationFrame } from ${dist("runtime/migrations/migration_failure_location.mjs")};
throw new Error([
  renderMigrationTimeBudgetStop({ kind: "candidate", engine: "PostgreSQL", budgetMilliseconds: 120000 }),
  renderMigrationLocationFrame({ schemaVersion: 1, filename: ${JSON.stringify(slow)}, statement: null, line: null }),
].join("\\n"));
`,
    lostTransport: `import { MysqlTransportError } from ${dist("targets/mysql/mysql_process.mjs")};
throw new MysqlTransportError();
`,
    rollbackFailed: `import { mysqlMigrationBudgetMessage } from ${dist("targets/mysql/mysql_runtime.mjs")};
throw new AggregateError([
  new Error(mysqlMigrationBudgetMessage({ status: "stopped", applied: [], filename: ${JSON.stringify(slow)}, budgetMilliseconds: 120000, partialStateRetained: true }, "candidate")),
  new Error("PRIVATE_ROLLBACK_CANARY"),
], "The runtime operation failed and its owned runtime could not be removed automatically.");
`,
  };
  const fail = async (manager, action = "run") => {
    const directory = await mkdtemp(join(tmpdir(), "rehearsal-time-budget-"));
    await writeFile(join(directory, "manager.mjs"), managers[manager]);
    await copyFile(
      join(
        process.cwd(),
        "tests/fixtures/rehearsal-project/rehearsal.config.mjs",
      ),
      join(directory, "rehearsal.config.mjs"),
    );
    try {
      await createRuntimeCommands({
        packageRoot: directory,
        projectRoot: directory,
        managerPath: join(directory, "manager.mjs"),
        getActivePackageFingerprint: () => null,
        resolveEngineSelection: () => ({
          context: "fixture-local",
          endpoint: "unix:///fixture.sock",
          identity: "a".repeat(64),
          selectionSource: "default-context",
        }),
        inspectEngineCapacity: () => undefined,
      }).runManager({
        action,
        flags: { json: true, plain: true },
        configPath: "rehearsal.config.mjs",
        candidates: confirmed,
      });
    } catch (error) {
      return error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    throw new Error("The manager was expected to fail.");
  };
  const resourceAdvice =
    /resource shortage|increase Docker|rehearsal doctor|--debug/u;

  it.each(["mysql", "postgresql"])(
    "is the candidate's failure for a %s run: it names the file and the budget, not resources",
    async (manager) => {
      const failure = await fail(manager);
      expect(failure.category).toBe("migration_candidate_failure");
      expect(failure.exitCode).toBe(6);
      expect(failure.code).toBe("MANAGER_RUN_FAILED");
      expect(failure.message).toBe(
        `${slow} ran past its 120-second budget and was stopped (migration 2 of 2 for primary).`,
      );
      expect(failure.context).toEqual({
        action: "run",
        target: "primary",
        migrationTimeout: { schemaVersion: 1, budgetSeconds: 120 },
        failedMigration: {
          target: "primary",
          filename: slow,
          sha256: "c".repeat(64),
          position: 2,
          count: 2,
          statement: null,
          line: null,
        },
      });
      expect(failure.suggestions).toHaveLength(3);
      expect(failure.suggestions[0]).toBe(
        manager === "mysql"
          ? `Check ${slow} for a statement that runs for a long time or waits on a lock.`
          : `Check ${slow} for statements that run for a long time.`,
      );
      expect(failure.suggestions[1]).toContain("rehearsal run again");
      expect(failure.suggestions.join("\n")).not.toMatch(resourceAdvice);
      expect(failure.refused).toBeUndefined();
      // Node's stack and the manager's source line stay out of what is reported.
      expect(failure.actual).toBe(
        `Error: The confirmed candidate ${manager === "mysql" ? "MySQL" : "PostgreSQL"} migration ran past its 120-second budget and was stopped. SQL and provider output are withheld.`,
      );
      const human = renderCliFailureOutput(failure, []);
      expect(human.exitCode).toBe(6);
      expect(human.text.split("\n")[0]).toBe(
        `Rehearsal stopped: ${slow} ran past its 120-second budget and was stopped (migration 2 of 2 for primary).`,
      );
      expect(human.text).toContain(
        "Actual: The file was still running when its time budget ended, so the database reported no error.",
      );
      expect(human.text).not.toContain("Context:");
      expect(human.text).not.toContain("Refused:");
      expect(human.text).toContain("(migration_candidate_failure)");
      const json = JSON.parse(renderCliFailureOutput(failure, ["--json"]).text);
      expect(json.error.context.migrationTimeout).toEqual({
        schemaVersion: 1,
        budgetSeconds: 120,
      });
      expect(json.error.context.failedMigration.filename).toBe(slow);
    },
  );

  it("tells migrate to reset first, with the same category", async () => {
    const failure = await fail("mysql", "migrate");
    expect(failure.category).toBe("migration_candidate_failure");
    expect(failure.code).toBe("MANAGER_MIGRATE_FAILED");
    expect(failure.suggestions[1]).toBe(
      "Then run rehearsal reset: MySQL kept the statements that ran before the file was stopped, and the sandbox refuses further migrations until it is recreated. Review the new candidate set with rehearsal candidates, then run rehearsal migrate again.",
    );
  });

  it("keeps the cleanup warning in the terminal view when the rollback failed too", async () => {
    const failure = await fail("rollbackFailed");
    expect(failure.category).toBe("migration_candidate_failure");
    expect(failure.context.failedMigration.filename).toBe(slow);
    const human = renderCliFailureOutput(failure, []).text;
    expect(human).toContain(
      "Owned rollback cleanup could not be confirmed. Resources may remain; inspect activity and status before retrying. No cleanup success is claimed.",
    );
    expect(human).not.toContain("PRIVATE_ROLLBACK_CANARY");
    expect(JSON.stringify(serializeRehearsalError(failure))).not.toContain(
      "PRIVATE_ROLLBACK_CANARY",
    );
  });

  it("leaves a lost transport a runtime dependency failure with its resource advice", async () => {
    const failure = await fail("lostTransport");
    expect(failure.category).toBe("runtime_dependency_failure");
    expect(failure.exitCode).toBe(9);
    expect(failure.message).toBe(
      "The local Rehearsal run operation did not complete.",
    );
    expect(failure.context).not.toHaveProperty("migrationTimeout");
    expect(failure.context).not.toHaveProperty("failedMigration");
    expect(failure.suggestions.join("\n")).toMatch(resourceAdvice);
  });
});
